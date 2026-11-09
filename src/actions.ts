import type ModuleInstance from './main.js'

export type ActionsSchema = {
	timer_transport: { options: { operation: 'start' | 'stop' | 'toggle' | 'reset' } }
	set_mode: { options: { mode: 'countdown' | 'stopwatch' } }
	set_time: { options: { hours: number; minutes: number; seconds: number; start: boolean } }
	adjust_time: { options: { amount: number; unit: 'seconds' | 'minutes' } }
	set_overtime: { options: { enabled: boolean } }
	set_timer_appearance: {
		options: {
			warning_seconds: number
			critical_seconds: number
			enough_color: string
			warning_color: string
			critical_color: string
			blink_at_end: boolean
		}
	}
	load_preset: { options: { preset_id: string } }
	set_message: { options: { text: string; color: string; visible: boolean } }
	message_visibility: { options: { operation: 'show' | 'hide' | 'toggle' } }
	set_video: {
		options: { label: string; remaining_seconds: number; duration_seconds: number; color: string; visible: boolean }
	}
	video_visibility: { options: { operation: 'show' | 'hide' | 'toggle' } }
	set_display: {
		options: { brightness: number; clock_visible: boolean; clock_color: string; time_format: 'HH:MM:SS' | 'MM:SS' }
	}
}

const transportChoices = [
	{ id: 'start', label: 'Start' },
	{ id: 'stop', label: 'Stop' },
	{ id: 'toggle', label: 'Toggle start/stop' },
	{ id: 'reset', label: 'Reset' },
]

const colorField = <T extends string>(id: T, label: string, defaultValue: string) => ({
	type: 'textinput' as const,
	id,
	label,
	default: defaultValue,
	regex: '/^#[0-9a-fA-F]{6}$/',
})

function resolveText(value: string): string {
	return String(value ?? '')
}

function resolveColor(value: string, label: string): string {
	const color = resolveText(value)
	if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error(`${label} must resolve to a six-digit hex color`)
	return color
}

export function updateActions(self: ModuleInstance): void {
	const presetChoices = (self.deviceConfig?.presets || []).map((preset) => ({ id: preset.id, label: preset.name }))
	if (!presetChoices.length) presetChoices.push({ id: '', label: 'No presets available' })
	self.setActionDefinitions({
		timer_transport: {
			name: 'Timer: Transport',
			options: [
				{
					type: 'dropdown',
					id: 'operation',
					label: 'Operation',
					default: 'toggle',
					choices: transportChoices,
					disableAutoExpression: true,
				},
			],
			callback: async (event, context) =>
				self.send('/timer/action', 'POST', { action: event.options.operation }, true, context.signal),
		},
		set_mode: {
			name: 'Timer: Set mode',
			options: [
				{
					type: 'dropdown',
					id: 'mode',
					label: 'Mode',
					default: 'countdown',
					choices: [
						{ id: 'countdown', label: 'Countdown' },
						{ id: 'stopwatch', label: 'Stopwatch' },
					],
					disableAutoExpression: true,
				},
			],
			callback: async (event, context) =>
				self.send('/timer', 'PUT', { mode: event.options.mode }, true, context.signal),
		},
		set_time: {
			name: 'Timer: Set time',
			options: [
				{ type: 'number', id: 'hours', label: 'Hours', default: 0, min: 0, max: 99 },
				{ type: 'number', id: 'minutes', label: 'Minutes', default: 10, min: 0, max: 5999, asInteger: true },
				{ type: 'number', id: 'seconds', label: 'Seconds', default: 0, min: 0, max: 5999, asInteger: true },
				{ type: 'checkbox', id: 'start', label: 'Start immediately', default: false },
			],
			callback: async (event, context) => {
				const durationMs =
					(Number(event.options.hours) * 3600 + Number(event.options.minutes) * 60 + Number(event.options.seconds)) *
					1000
				await self.send('/timer', 'PUT', { durationMs }, false, context.signal)
				if (event.options.start) await self.send('/timer/action', 'POST', { action: 'start' }, true, context.signal)
				else await self.poll(context.signal)
			},
		},
		adjust_time: {
			name: 'Timer: Adjust time',
			options: [
				{ type: 'number', id: 'amount', label: 'Amount (negative subtracts)', default: 1, min: -86400, max: 86400 },
				{
					type: 'dropdown',
					id: 'unit',
					label: 'Unit',
					default: 'minutes',
					choices: [
						{ id: 'seconds', label: 'Seconds' },
						{ id: 'minutes', label: 'Minutes' },
					],
					expressionDescription: 'Must resolve to "seconds" or "minutes"',
				},
			],
			callback: async (event, context) => {
				const multiplier = event.options.unit === 'seconds' ? 1000 : 60000
				await self.send('/timer', 'PUT', { jogMs: Number(event.options.amount) * multiplier }, true, context.signal)
			},
		},
		set_overtime: {
			name: 'Timer: Set negative overtime',
			options: [{ type: 'checkbox', id: 'enabled', label: 'Continue below zero', default: true }],
			callback: async (event, context) =>
				self.send('/timer', 'PUT', { continueNegative: event.options.enabled }, true, context.signal),
		},
		set_timer_appearance: {
			name: 'Timer: Set thresholds and colors',
			options: [
				{
					type: 'number',
					id: 'warning_seconds',
					label: 'Warning threshold in seconds (variables allowed)',
					default: 120,
					min: 0,
					max: 86400,
				},
				{
					type: 'number',
					id: 'critical_seconds',
					label: 'Critical threshold in seconds (variables allowed)',
					default: 60,
					min: 0,
					max: 86400,
				},
				colorField('enough_color', 'Enough-time color', '#00ff00'),
				colorField('warning_color', 'Warning color', '#ffd000'),
				colorField('critical_color', 'Critical color', '#ff0000'),
				{ type: 'checkbox', id: 'blink_at_end', label: 'Blink at zero / in overtime', default: true },
			],
			callback: async (event, context) => {
				const warning = Number(event.options.warning_seconds)
				const critical = Number(event.options.critical_seconds)
				if (critical > warning) throw new Error('Critical threshold must not exceed warning threshold')
				await self.send(
					'/config',
					'PUT',
					{
						timer: {
							thresholdsMs: { warning: warning * 1000, critical: critical * 1000 },
							colors: {
								normal: resolveColor(event.options.enough_color, 'Enough-time color'),
								warning: resolveColor(event.options.warning_color, 'Warning color'),
								critical: resolveColor(event.options.critical_color, 'Critical color'),
							},
							blinkAtEnd: event.options.blink_at_end,
						},
					},
					true,
					context.signal,
				)
			},
		},
		load_preset: {
			name: 'Timer: Load STGTIME preset',
			options: [
				{
					type: 'dropdown',
					id: 'preset_id',
					label: 'Preset',
					default: presetChoices[0]?.id || '',
					choices: presetChoices,
					allowCustom: true,
					expressionDescription: 'Must resolve to an STGTIME preset id',
				},
			],
			callback: async (event, context) => {
				if (!event.options.preset_id) throw new Error('No STGTIME preset is available')
				await self.send(
					`/presets/${encodeURIComponent(event.options.preset_id)}`,
					'POST',
					undefined,
					true,
					context.signal,
				)
			},
		},
		set_message: {
			name: 'Message: Set content',
			options: [
				{
					type: 'textinput',
					id: 'text',
					label: 'Message (maximum 64 characters; variables allowed)',
					default: '',
					useVariables: true,
				},
				colorField('color', 'Color (hex)', '#ffffff'),
				{ type: 'checkbox', id: 'visible', label: 'Show message', default: true },
			],
			callback: async (event, context) => {
				const text = resolveText(event.options.text)
				if ([...text].length > 64) throw new Error('Message must not exceed 64 characters')
				await self.send(
					'/message',
					'PUT',
					{
						text,
						color: resolveColor(event.options.color, 'Message color'),
						visible: event.options.visible,
					},
					true,
					context.signal,
				)
			},
		},
		message_visibility: {
			name: 'Message: Visibility',
			options: [
				{
					type: 'dropdown',
					id: 'operation',
					label: 'Operation',
					default: 'toggle',
					choices: [
						{ id: 'show', label: 'Show' },
						{ id: 'hide', label: 'Hide' },
						{ id: 'toggle', label: 'Toggle' },
					],
					disableAutoExpression: true,
				},
			],
			callback: async (event, context) => {
				const visible =
					event.options.operation === 'toggle' ? !self.deviceState?.message.visible : event.options.operation === 'show'
				await self.send('/message', 'PUT', { visible }, true, context.signal)
			},
		},
		set_video: {
			name: 'Video: Set state',
			options: [
				{
					type: 'textinput',
					id: 'label',
					label: 'Label (maximum 8 characters; variables allowed)',
					default: 'VIDEO',
					useVariables: true,
				},
				{
					type: 'number',
					id: 'remaining_seconds',
					label: 'Remaining seconds (variables allowed)',
					default: 0,
					min: 0,
					max: 86400,
				},
				{
					type: 'number',
					id: 'duration_seconds',
					label: 'Duration seconds (variables allowed)',
					default: 0,
					min: 0,
					max: 86400,
				},
				colorField('color', 'Video color', '#00ff48'),
				{ type: 'checkbox', id: 'visible', label: 'Show video state', default: true },
			],
			callback: async (event, context) => {
				const label = resolveText(event.options.label)
				if ([...label].length > 8) throw new Error('Video label must not exceed 8 characters')
				await self.send(
					'/video',
					'PUT',
					{
						label,
						remainingMs: Number(event.options.remaining_seconds) * 1000,
						durationMs: Number(event.options.duration_seconds) * 1000,
						color: resolveColor(event.options.color, 'Video color'),
						visible: event.options.visible,
					},
					true,
					context.signal,
				)
			},
		},
		video_visibility: {
			name: 'Video: Visibility',
			options: [
				{
					type: 'dropdown',
					id: 'operation',
					label: 'Operation',
					default: 'toggle',
					choices: [
						{ id: 'show', label: 'Show' },
						{ id: 'hide', label: 'Hide' },
						{ id: 'toggle', label: 'Toggle' },
					],
					disableAutoExpression: true,
				},
			],
			callback: async (event, context) => {
				const visible =
					event.options.operation === 'toggle' ? !self.deviceState?.video.visible : event.options.operation === 'show'
				await self.send('/video', 'PUT', { ...self.deviceState?.video, visible }, true, context.signal)
			},
		},
		set_display: {
			name: 'Display: Set basic options',
			options: [
				{ type: 'number', id: 'brightness', label: 'Brightness percent', default: 85, min: 1, max: 100 },
				{ type: 'checkbox', id: 'clock_visible', label: 'Show NTP clock', default: true },
				colorField('clock_color', 'Clock color', '#ff8800'),
				{
					type: 'dropdown',
					id: 'time_format',
					label: 'Main time format',
					default: 'HH:MM:SS',
					choices: [
						{ id: 'HH:MM:SS', label: 'HH:MM:SS' },
						{ id: 'MM:SS', label: 'MM:SS' },
					],
					disableAutoExpression: true,
				},
			],
			callback: async (event, context) =>
				self.send(
					'/config',
					'PUT',
					{
						display: {
							brightness: Number(event.options.brightness),
							clockVisible: event.options.clock_visible,
							clockColor: resolveColor(event.options.clock_color, 'Clock color'),
							format: event.options.time_format,
						},
					},
					true,
					context.signal,
				),
		},
	})
}
