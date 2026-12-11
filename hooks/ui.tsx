import type { EngineInterface, RenderChildren, RenderSurface } from 'claude-code'

import type { Tone } from './smart'

export type Ui = ReturnType<EngineInterface['ui']['resolve']>
export type Press = { surface: RenderSurface }
export type Paint = Tone | 'inactive' | 'claude'

export function clip(value: string, most: number): string {
  return value.length > most ? `${value.slice(0, Math.max(1, most - 1)).trimEnd()}…` : value
}

export function label(
  ui: Ui,
  text: string,
  count?: number | string,
  side?: RenderChildren,
  isName = false,
): RenderChildren {
  const { Box, Text } = ui
  const shown = isName ? text : text.toUpperCase()

  return (
    <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
      <Text size="caption" weight="semibold" dimColor>
        {count === undefined ? shown : `${shown} · ${count}`}
      </Text>
      {side}
    </Box>
  )
}

export function quiet(ui: Ui, text: string): RenderChildren {
  const { Text } = ui

  return (
    <Text dimColor size="footnote">
      {text}
    </Text>
  )
}

export function card(
  ui: Ui,
  key: string,
  tone: Paint | undefined,
  children: RenderChildren,
  isStrong = false,
): RenderChildren {
  const { Box } = ui

  return (
    <Box
      key={key}
      flexDirection="column"
      gap="xs"
      paddingX="sm"
      paddingY="xs"
      borderStyle={isStrong ? 'bold' : 'round'}
      borderColor={tone ?? 'inactive'}
      borderDimColor={tone === undefined}
    >
      {children}
    </Box>
  )
}

export type RowProps = {
  id: string
  pressKey: string
  tone: Paint
  title: string
  meta?: RenderChildren
  isOpen?: boolean
  indent?: number
  onPress: (press: Press) => void
  detail?: RenderChildren
}

export function row(ui: Ui, p: RowProps): RenderChildren {
  const { Box, Text, Button } = ui

  return (
    <Box key={p.id} flexDirection="column" gap="xs" marginLeft={p.indent ?? 0}>
      <Box flexDirection="row" gap="xs" alignItems="flex-start">
        <Text color={p.tone}>{p.isOpen ? '▾' : '●'}</Text>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Button key={p.pressKey} plain onPress={p.onPress} hover={{ underline: true }}>
            <Text weight={p.isOpen ? 'bold' : 'medium'}>{p.title}</Text>
          </Button>
          {p.meta}
        </Box>
      </Box>
      {p.isOpen && p.detail}
    </Box>
  )
}

export type StatProps = {
  id: string
  value: number
  name: string
  tone: Paint
  onPress: () => void
}

export function stat(ui: Ui, p: StatProps): RenderChildren {
  const { Box, Text, Button } = ui
  const isNone = p.value === 0

  return (
    <Box
      key={`stat-box-${p.id}`}
      flexDirection="column"
      flexGrow={1}
      minWidth={11}
      paddingX="sm"
      borderStyle="round"
      borderColor={isNone ? 'inactive' : p.tone}
      borderDimColor={isNone}
    >
      <Text size="title" weight="bold" color={isNone ? 'inactive' : p.tone}>
        {String(p.value)}
      </Text>
      <Button key={`stat-${p.id}`} plain dimColor onPress={p.onPress} hover={{ underline: true }}>
        {p.name}
      </Button>
    </Box>
  )
}

export type TabItem<Id extends string> = { id: Id; text: string }

export function tabBar<Id extends string>(
  ui: Ui,
  items: TabItem<Id>[],
  current: Id,
  onPick: (id: Id) => void,
): RenderChildren {
  const { Box, Button } = ui

  return (
    <Box flexDirection="row" gap="xs" flexWrap="wrap">
      {items.map(one => (
        <Button
          key={`tab-${one.id}`}
          variant={current === one.id ? 'primary' : 'secondary'}
          onPress={() => onPick(one.id)}
        >
          {one.text}
        </Button>
      ))}
    </Box>
  )
}
