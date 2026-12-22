/**
 * Virtualized native chat transcript matching Æven's exact `HeroShell.module.css`,
 * `MessageItem.module.css`, and `MessageIconActions.tsx`:
 * - Centered 60px `Æven` wordmark + greeting on empty state
 * - `30px` radius right-aligned user bubbles (`minHeight: 50`, `paddingVertical: 10, paddingHorizontal: 18`) with timestamp
 * - `16px / 26px` Google Sans Flex assistant prose on `#f2f2f2` / `#111111` canvas
 * - Exact 6-icon assistant action row: Copy, Thumbs Up, Thumbs Down, Read Aloud, Share, Fork/Branch
 */

import { memo, useCallback, useRef, useState, type ReactElement } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  type ListRenderItem,
} from 'react-native'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ChatMessage, ToolCallView } from '../api/types'
import { FONT_MEDIUM, FONT_REGULAR, type Theme } from '../theme'
import {
  BranchIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  Share2Icon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Volume2Icon,
} from './Icons'

type MarkdownBlock =
  | { readonly kind: 'code'; readonly lang: string; readonly code: string }
  | { readonly kind: 'text'; readonly text: string }

function splitBlocks(raw: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const fence = /```([A-Za-z0-9_+-]*)\n([\s\S]*?)```/gu
  let cursor = 0
  for (const match of raw.matchAll(fence)) {
    const start = match.index ?? 0
    if (start > cursor) {
      const prose = raw.slice(cursor, start).trim()
      if (prose !== '') blocks.push({ kind: 'text', text: prose })
    }
    blocks.push({ kind: 'code', lang: match[1] ?? '', code: (match[2] ?? '').replace(/\n$/u, '') })
    cursor = start + match[0].length
  }
  const tail = raw.slice(cursor).trim()
  if (tail !== '') blocks.push({ kind: 'text', text: tail })
  return blocks
}

const CodeBlock = memo(function CodeBlock({
  lang,
  code,
  theme,
}: {
  readonly lang: string
  readonly code: string
  readonly theme: Theme
}): ReactElement {
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    void Clipboard.setStringAsync(code)
    void Haptics.selectionAsync().catch(() => undefined)
    setCopied(true)
    setTimeout(() => { setCopied(false) }, 1000)
  }
  return (
    <View style={[styles.codeWrap, { backgroundColor: theme.codeBg }]}>
      <View style={[styles.codeHeader, { backgroundColor: theme.codeBanner, borderBottomColor: theme.borderSubtle }]}>
        <Text style={[styles.codeLang, { color: theme.textTertiary }]}>{lang || 'code'}</Text>
        <Pressable hitSlop={8} onPress={copy} style={styles.copyBtn}>
          {copied
            ? <CheckIcon size={14} color={theme.textSecondary} />
            : <CopyIcon size={14} color={theme.textSecondary} />}
          <Text style={[styles.copyLabel, { color: theme.textSecondary }]}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeScroll}>
        <Text selectable style={[styles.codeText, { color: theme.text }]}>{code}</Text>
      </ScrollView>
    </View>
  )
})

const ToolPill = memo(function ToolPill({ tool, theme }: { readonly tool: ToolCallView; readonly theme: Theme }): ReactElement {
  return (
    <View style={[styles.toolPill, { backgroundColor: theme.surface }]}>
      {!tool.done
        ? <ActivityIndicator size="small" color={theme.text} />
        : <CheckIcon size={14} color={tool.isError ? theme.danger : theme.textSecondary} />}
      <Text numberOfLines={1} style={[styles.toolName, { color: theme.textSecondary }]}>
        {tool.name}
      </Text>
    </View>
  )
})

function formatTime(timestamp: number | undefined): string | undefined {
  if (timestamp === undefined) return undefined
  try {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return undefined
  }
}

const MessageRow = memo(function MessageRow({
  message,
  theme,
}: {
  readonly message: ChatMessage
  readonly theme: Theme
}): ReactElement {
  const [reasoningOpen, setReasoningOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [vote, setVote] = useState<'up' | 'down' | null>(null)
  const time = formatTime(message.timestamp)

  if (message.role === 'user') {
    return (
      <View style={styles.userRow}>
        <View style={[styles.userBubble, { backgroundColor: theme.userBubble }]}>
          <Text selectable style={[styles.bodyText, { color: theme.text }]}>{message.text}</Text>
          {time !== undefined && (
            <Text style={[styles.timestamp, { color: theme.textTertiary }]}>{time}</Text>
          )}
        </View>
      </View>
    )
  }

  const copyReply = (): void => {
    void Clipboard.setStringAsync(message.text)
    void Haptics.selectionAsync().catch(() => undefined)
    setCopied(true)
    setTimeout(() => { setCopied(false) }, 1000)
  }

  const shareReply = (): void => {
    void Share.share({ message: message.text }).catch(() => undefined)
  }

  const blocks = splitBlocks(message.text)
  return (
    <View style={styles.assistantRow}>
      {message.reasoning !== undefined && message.reasoning.trim() !== '' && (
        <Pressable
          onPress={() => { setReasoningOpen(v => !v) }}
          style={[styles.reasoningBox, { backgroundColor: theme.surface }]}
        >
          <View style={styles.reasoningHeader}>
            <Text style={[styles.reasoningTitle, { color: theme.textSecondary }]}>Reasoning</Text>
            {reasoningOpen
              ? <ChevronUpIcon size={14} color={theme.textTertiary} />
              : <ChevronDownIcon size={14} color={theme.textTertiary} />}
          </View>
          {reasoningOpen && (
            <Text selectable style={[styles.reasoningBody, { color: theme.textSecondary }]}>
              {message.reasoning}
            </Text>
          )}
        </Pressable>
      )}

      {message.tools !== undefined && message.tools.length > 0 && (
        <View style={styles.toolsWrap}>
          {message.tools.map(tool => <ToolPill key={tool.id} tool={tool} theme={theme} />)}
        </View>
      )}

      {blocks.map((block, index) => (
        block.kind === 'code'
          ? <CodeBlock key={index} lang={block.lang} code={block.code} theme={theme} />
          : <Text key={index} selectable style={[styles.bodyText, styles.proseBlock, { color: theme.text }]}>{block.text}</Text>
      ))}

      {message.streaming === true
        ? (
          <View style={styles.streamingRow}>
            <ActivityIndicator size="small" color={theme.text} />
          </View>
        )
        : message.text.trim() !== '' && (
          <View style={styles.actionsRow}>
            <Pressable
              accessibilityLabel="Copy"
              hitSlop={6}
              onPress={copyReply}
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.5 }]}
            >
              {copied
                ? <CheckIcon size={16} color={theme.text} />
                : <CopyIcon size={16} color={theme.text} />}
            </Pressable>
            <Pressable
              accessibilityLabel="Good response"
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => undefined)
                setVote(v => v === 'up' ? null : 'up')
              }}
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.5 }]}
            >
              <ThumbsUpIcon size={16} color={vote === 'up' ? '#3274ff' : theme.text} />
            </Pressable>
            <Pressable
              accessibilityLabel="Bad response"
              hitSlop={6}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => undefined)
                setVote(v => v === 'down' ? null : 'down')
              }}
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.5 }]}
            >
              <ThumbsDownIcon size={16} color={vote === 'down' ? theme.danger : theme.text} />
            </Pressable>
            <Pressable
              accessibilityLabel="Read aloud"
              hitSlop={6}
              onPress={() => { void Haptics.selectionAsync().catch(() => undefined) }}
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.5 }]}
            >
              <Volume2Icon size={16} color={theme.text} />
            </Pressable>
            <Pressable
              accessibilityLabel="Share"
              hitSlop={6}
              onPress={shareReply}
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.5 }]}
            >
              <Share2Icon size={16} color={theme.text} />
            </Pressable>
            <Pressable
              accessibilityLabel="Branch from here"
              hitSlop={6}
              onPress={() => { void Haptics.selectionAsync().catch(() => undefined) }}
              style={({ pressed }) => [styles.actionBtn, pressed && { opacity: 0.5 }]}
            >
              <BranchIcon size={15} color={theme.text} />
            </Pressable>
          </View>
        )}

      {message.error !== undefined && (
        <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
          <Text style={[styles.errorText, { color: theme.danger }]}>{message.error}</Text>
        </View>
      )}
    </View>
  )
})

const keyOf = (item: ChatMessage): string => item.id

export interface MessageListProps {
  readonly theme: Theme
  readonly messages: readonly ChatMessage[]
  readonly loading: boolean
  readonly greeting?: string
}

export const MessageList = memo(function MessageList({
  theme,
  messages,
  loading,
  greeting,
}: MessageListProps): ReactElement {
  const insets = useSafeAreaInsets()
  const listRef = useRef<FlatList<ChatMessage>>(null)

  const renderItem: ListRenderItem<ChatMessage> = useCallback(
    ({ item }) => <MessageRow message={item} theme={theme} />,
    [theme],
  )

  if (loading && messages.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="small" color={theme.text} />
      </View>
    )
  }

  if (messages.length === 0) {
    return (
      <View style={[styles.hero, { paddingTop: insets.top + 56 }]}>
        <Text style={[styles.wordmark, { color: theme.text }]}>Æven</Text>
        <Text style={[styles.greeting, { color: theme.text }]}>
          {greeting ?? 'What can I help with?'}
        </Text>
      </View>
    )
  }

  return (
    <FlatList
      ref={listRef}
      data={messages}
      keyExtractor={keyOf}
      renderItem={renderItem}
      initialNumToRender={16}
      maxToRenderPerBatch={12}
      windowSize={9}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.listContent, { paddingTop: insets.top + 68 }]}
      onContentSizeChange={() => {
        listRef.current?.scrollToEnd({ animated: false })
      }}
    />
  )
})

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hero: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  wordmark: { fontFamily: FONT_MEDIUM, fontSize: 60, lineHeight: 80, letterSpacing: -1, textAlign: 'center' },
  greeting: { fontFamily: FONT_REGULAR, fontSize: 16, lineHeight: 22, paddingBottom: 24, textAlign: 'center' },
  listContent: { paddingHorizontal: 16, paddingBottom: 28, gap: 28 },
  userRow: { alignItems: 'flex-end' },
  userBubble: {
    maxWidth: '86%',
    minHeight: 50,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 30,
    justifyContent: 'center',
  },
  timestamp: { fontFamily: FONT_REGULAR, fontSize: 12.5, textAlign: 'right', marginTop: 4 },
  assistantRow: { alignItems: 'stretch', gap: 12 },
  actionsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 2 },
  actionBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyText: { fontFamily: FONT_REGULAR, fontSize: 16, lineHeight: 26 },
  proseBlock: { paddingHorizontal: 2 },
  codeWrap: { borderRadius: 20, overflow: 'hidden' },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeLang: { fontFamily: FONT_REGULAR, fontSize: 12 },
  copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  copyLabel: { fontFamily: FONT_REGULAR, fontSize: 12 },
  codeScroll: { padding: 14 },
  codeText: { fontFamily: MONO, fontSize: 14, lineHeight: 22 },
  reasoningBox: { borderRadius: 20, paddingHorizontal: 14, paddingVertical: 10 },
  reasoningHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reasoningTitle: { fontFamily: FONT_MEDIUM, fontSize: 14 },
  reasoningBody: { fontFamily: FONT_REGULAR, fontSize: 14, lineHeight: 22, marginTop: 8 },
  toolsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  toolPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
  },
  toolName: { fontFamily: FONT_REGULAR, fontSize: 13 },
  streamingRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4 },
  errorBox: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 16 },
  errorText: { fontFamily: FONT_REGULAR, fontSize: 14, flex: 1 },
})
