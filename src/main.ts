import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { updateActions, type ActionsSchema } from './actions.js'
import { StgtimeApiError, StgtimeClient } from './client.js'
import { getConfigFields, normalizeConfig } from './config.js'
import { updateFeedbacks, type FeedbacksSchema } from './feedbacks.js'
import { updatePresets } from './presets.js'
import type { ModuleConfig, ModuleSecrets, StgtimeConfig, StgtimeState } from './types.js'
import { formatTime, timerTimeState } from './types.js'
import { UpgradeScripts } from './upgrades.js'
import { updateVariableDefinitions, type VariablesSchema } from './variables.js'

export type ModuleSchema = {
	config: ModuleConfig
	secrets: ModuleSecrets
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

export default class ModuleInstance extends InstanceBase<ModuleSchema> {
	config!: ModuleConfig
	secrets: ModuleSecrets = { apiToken: '' }
	deviceState: StgtimeState | null = null
	deviceConfig: StgtimeConfig | null = null
	displayPng64 = ''
	connected = false
	private pollTimer: ReturnType<typeof setInterval> | undefined
	private configPollsRemaining = 0
	private polling = false
	private lastPresetKey = ''
	private lastErrorMessage = ''
	private readonly displayFeedbackIds = new Set<string>()

	async init(config: ModuleConfig, _isFirstInit: boolean, secrets: ModuleSecrets): Promise<void> {
		this.config = normalizeConfig(config)
		this.secrets = { apiToken: String(secrets?.apiToken || '').trim() }
		updateVariableDefinitions(this)
		updateActions(this)
		updateFeedbacks(this)
		updatePresets(this)
		await this.applyConfig()
	}

	async destroy(): Promise<void> {
		this.stopPolling()
	}

	async configUpdated(config: ModuleConfig, secrets: ModuleSecrets): Promise<void> {
		this.config = normalizeConfig(config)
		this.secrets = { apiToken: String(secrets?.apiToken || '').trim() }
		this.deviceConfig = null
		this.configPollsRemaining = 0
		this.lastPresetKey = ''
		await this.applyConfig()
	}

	getConfigFields(): SomeCompanionConfigField[] {
		return getConfigFields()
	}

	private startPolling(): void {
		this.pollTimer = setInterval(() => void this.poll(), this.config.pollInterval)
	}

	private async applyConfig(): Promise<void> {
		this.stopPolling()
		if (!this.config.host) {
			this.connected = false
			this.setVariableValues({ connected: false })
			this.updateStatus(InstanceStatus.BadConfig, 'Host is required')
			this.checkFeedbacks('connected')
			return
		}
		this.updateStatus(InstanceStatus.Connecting)
		this.startPolling()
		await this.poll()
	}

	private stopPolling(): void {
		if (this.pollTimer) clearInterval(this.pollTimer)
		this.pollTimer = undefined
	}

	private async request<T>(path: string, method = 'GET', payload?: unknown, signal?: AbortSignal): Promise<T> {
		return new StgtimeClient({
			host: this.config.host,
			port: this.config.port,
			apiToken: this.secrets.apiToken,
		}).request<T>(path, method, payload, signal)
	}

	async send(
		path: string,
		method: 'POST' | 'PUT',
		payload?: unknown,
		refresh = true,
		signal?: AbortSignal,
	): Promise<void> {
		try {
			await this.request(path, method, payload, signal)
			if (refresh) await this.poll(signal)
		} catch (error) {
			if (signal?.aborted) throw error
			if (
				error instanceof StgtimeApiError &&
				error.status >= 400 &&
				error.status < 500 &&
				error.status !== 401 &&
				error.status !== 403
			) {
				this.log('warn', `Action rejected: ${error.message}`)
			} else {
				this.handleError(error)
			}
			throw error
		}
	}

	async poll(signal?: AbortSignal): Promise<void> {
		if (this.polling || !this.config.host) return
		this.polling = true
		try {
			const client = new StgtimeClient({
				host: this.config.host,
				port: this.config.port,
				apiToken: this.secrets.apiToken,
			})
			const [state, displayPng64] = await Promise.all([
				client.request<StgtimeState>('/state', 'GET', undefined, signal),
				this.displayFeedbackIds.size
					? client.requestPngBase64('/display.png', signal).catch(() => '')
					: Promise.resolve(''),
			])
			this.deviceState = state
			const displayChanged = Boolean(displayPng64 && displayPng64 !== this.displayPng64)
			if (displayPng64) this.displayPng64 = displayPng64
			if (!this.deviceConfig || this.configPollsRemaining <= 0) {
				this.deviceConfig = await client.request<StgtimeConfig>('/config', 'GET', undefined, signal)
				this.configPollsRemaining = Math.max(1, Math.round(30000 / this.config.pollInterval))
				const presetKey = JSON.stringify(
					this.deviceConfig.presets.map((preset) => [preset.id, preset.name, preset.durationMs]),
				)
				if (presetKey !== this.lastPresetKey) {
					this.lastPresetKey = presetKey
					updateActions(this)
					updatePresets(this)
				}
			} else {
				this.configPollsRemaining -= 1
			}
			this.connected = true
			this.lastErrorMessage = ''
			this.updateStatus(InstanceStatus.Ok)
			this.updateVariables()
			this.checkFeedbacks(
				'connected',
				'timer_running',
				'timer_mode',
				'timer_state',
				'message_visible',
				'video_visible',
				'display_available',
			)
			if (displayChanged) this.checkFeedbacks('display_image')
		} catch (error) {
			if (signal?.aborted) throw error
			this.handleError(error)
		} finally {
			this.polling = false
		}
	}

	async displayImageValue(feedbackId: string, signal?: AbortSignal): Promise<string> {
		this.displayFeedbackIds.add(feedbackId)
		if (!this.displayPng64 && this.config.host) {
			try {
				this.displayPng64 = await new StgtimeClient({
					host: this.config.host,
					port: this.config.port,
					apiToken: this.secrets.apiToken,
				}).requestPngBase64('/display.png', signal)
			} catch (error) {
				if (signal?.aborted) throw error
				return ''
			}
		}
		return this.displayPng64 ? `data:image/png;base64,${this.displayPng64}` : ''
	}

	unsubscribeDisplayImage(feedbackId: string): void {
		this.displayFeedbackIds.delete(feedbackId)
		if (!this.displayFeedbackIds.size) this.displayPng64 = ''
	}

	private handleError(error: unknown): void {
		this.connected = false
		this.setVariableValues({ connected: false })
		this.checkFeedbacks('connected')
		if (error instanceof StgtimeApiError && (error.status === 401 || error.status === 403)) {
			this.updateStatus(InstanceStatus.ConnectionFailure, 'API authentication failed')
			return
		}
		const baseMessage = error instanceof Error ? error.message : String(error)
		const cause =
			error instanceof Error ? (error as Error & { cause?: { code?: string; message?: string } }).cause : undefined
		const detail = cause?.code || cause?.message
		const message = detail ? `${baseMessage} (${detail})` : baseMessage
		if (message !== this.lastErrorMessage) {
			this.lastErrorMessage = message
			this.log('error', `STGTIME connection failed: ${message}`)
		}
		this.updateStatus(InstanceStatus.ConnectionFailure, message)
	}

	private updateVariables(): void {
		const state = this.deviceState
		if (!state) return
		const showHours = this.deviceConfig?.display.format !== 'MM:SS'
		const duration = Math.max(0, state.timer.durationMs)
		const elapsed = state.timer.mode === 'countdown' ? duration - Math.max(0, state.timer.valueMs) : state.timer.valueMs
		const progress = duration > 0 ? Math.min(100, Math.max(0, Math.round((elapsed / duration) * 100))) : 0
		this.setVariableValues({
			connected: true,
			timer: formatTime(state.timer.valueMs, showHours),
			timer_value_ms: Math.round(state.timer.valueMs),
			timer_duration: formatTime(duration, showHours),
			timer_duration_ms: duration,
			timer_remaining_ms: Math.round(state.timer.remainingMs),
			timer_progress_percent: progress,
			timer_mode: state.timer.mode,
			timer_running: state.timer.running,
			timer_state: timerTimeState(state, this.deviceConfig),
			overtime_enabled: state.timer.continueNegative,
			message_text: state.message.text,
			message_visible: state.message.visible,
			video_label: state.video.label,
			video_remaining: formatTime(state.video.remainingMs, false),
			video_remaining_ms: state.video.remainingMs,
			video_visible: state.video.visible,
			version: state.system.version,
			display_driver: state.display.driver,
			display_available: state.display.available,
			ip_addresses: state.system.addresses.map((address) => address.address).join(', '),
		})
	}
}
