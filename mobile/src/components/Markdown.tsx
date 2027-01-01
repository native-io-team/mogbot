/**
 * An agent's reply, rendered natively: paragraphs, headings, lists (nested,
 * tasks), quotes, code with Copy, tables that scroll sideways, links. `marked`
 * tokenises; everything is drawn with RN views and nested Text, so Dynamic
 * Type behaves like the rest of the app.
 *
 * While a reply streams, only its last block is re-read on each tick: the
 * finished blocks before it are lexed once and kept (`splitStable`), so a
 * long reply costs the same per frame as a short one.
 *
 * A file path in code (`src/app/page.tsx`) or a link to one is tappable:
 * the chat fetches it from the Mac (`agents.fetchPath`) and opens it.
 */

import * as Clipboard from 'expo-clipboard';
import { columnAlign, unfenceShow, type PathCheck } from '@shipstudio/companion-protocol';
import { Lexer, type Token, type Tokens } from 'marked';
import {
  createContext,
  Fragment,
  memo,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { type LayoutChangeEvent, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { haptic } from '../lib/haptics';
import { splitMentions } from '../lib/rooms';
import { makeStyles, useColors } from '../lib/appearance';
import {
  alpha,
  fonts,
  lineHeight,
  radius,
  READ_LINE,
  READ_MAX_SCALE,
  space,
  type,
  type Palette,
  PRESSED,
} from '../lib/theme';
import { SideScroll } from './SideScroll';
import { stacksAt } from '../lib/overflow';
import { RedrawContext } from '../lib/redraw';
import { T } from './ui';
import { useComputer } from '../lib/computer';

/** Opens a path written in a reply; absent where paths can't be opened. */
export const PathContext = createContext<((path: string) => void) | null>(null);
/**
 * What the Mac said each path in this reply is (`agents.checkPaths`): a
 * missing one is muted and struck through, one outside what a tap may open is
 * plain text. Absent (an older Mac, or not checked yet): every path a link.
 */
export const PathKinds = createContext<ReadonlyMap<string, PathCheck['kind']> | null>(null);

/**
 * In a room, the members a reply can @mention, each with its name's colour:
 * a hand-off ("@Ops can you file it?") reads as one at a glance. Absent
 * outside a room, where nothing is tinted.
 */
export const MentionContext = createContext<{ name: string; color: string }[] | null>(null);

/** Plain words, with any member's @mention in that member's colour. */
/** Plain words with any `~/…` path in them made a path (still words otherwise). */
function BarePaths({ text }: { text: string }) {
  const found = [...text.matchAll(BARE_PATH)];
  if (!found.length) return <Mentioned text={text} />;
  const out: ReactNode[] = [];
  let at = 0;
  found.forEach((m, i) => {
    if (m.index > at) out.push(<Mentioned key={`t${i}`} text={text.slice(at, m.index)} />);
    out.push(
      <PathText key={`p${i}`} path={m[0]}>
        {m[0]}
      </PathText>
    );
    at = m.index + m[0].length;
  });
  if (at < text.length) out.push(<Mentioned key="end" text={text.slice(at)} />);
  return <>{out}</>;
}

/** Every path a reply's words name, for `agents.checkPaths`: in code, links and plain words. */
export function pathsIn(text: string): string[] {
  const found = new Set<string>();
  const walk = (tokens: Token[] | undefined) => {
    for (const t of tokens ?? []) {
      if (t.type === 'codespan') {
        const code = decode((t as Tokens.Codespan).text);
        if (looksLikePath(code)) found.add(code.trim());
      } else if (t.type === 'link' && looksLikePath((t as Tokens.Link).href)) {
        found.add((t as Tokens.Link).href.trim());
      } else if (t.type === 'text' && !(t as Tokens.Text).tokens) {
        for (const m of decode((t as Tokens.Text).text).matchAll(BARE_PATH)) found.add(m[0]);
      }
      const inner = t as { tokens?: Token[]; items?: { tokens?: Token[] }[] };
      walk(inner.tokens);
      for (const item of inner.items ?? []) walk(item.tokens);
    }
  };
  walk(Lexer.lex(text, { gfm: true, breaks: true }));
  return [...found];
}

function Mentioned({ text }: { text: string }) {
  const members = useContext(MentionContext);
  if (!members?.length || !text.includes('@')) return <>{text}</>;
  const parts = splitMentions(
    text,
    members.map((m) => m.name)
  );
  return (
    <>
      {parts.map((p, i) =>
        p.name ? (
          <Text
            key={i}
            style={{
              color: members.find((m) => m.name === p.name)?.color,
              fontFamily: fonts.medium,
            }}
          >
            {p.text}
          </Text>
        ) : (
          p.text
        )
      )}
    </>
  );
}

/**
 * Split at the last block boundary (a blank line outside a code fence):
 * everything before it is finished and won't change as more text arrives.
 */
export function splitStable(text: string): [string, string] {
  let fence: string | null = null;
  let boundary = 0;
  let at = 0;
  for (const line of text.split('\n')) {
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      if (!fence) fence = open[1][0];
      else if (open[1][0] === fence) fence = null;
    } else if (!fence && !line.trim() && at > 0) {
      boundary = at;
    }
    at += line.length + 1;
  }
  return [text.slice(0, boundary), text.slice(boundary)];
}

/**
 * While streaming, what's drawn holds back what can't settle yet: a line
 * break or space at the very end (with line breaks on, it drew an empty line
 * for a frame, the row a line taller until the next word came), and a last
 * line that is only the first one or two backticks (or tildes) of a fence
 * (a line of code for a frame, the block a line taller, then gone).
 */
export function withoutPartialFence(text: string): string {
  const trimmed = text.replace(/\s+$/, '');
  const at = trimmed.lastIndexOf('\n');
  return /^\s{0,3}(`{1,2}|~{1,2})$/.test(trimmed.slice(at + 1))
    ? trimmed.slice(0, Math.max(0, at)).replace(/\s+$/, '')
    : trimmed;
}

/**
 * What the words sit on, when it isn't the chat's own background (a step's
 * well, a card): a wide table's far edge fades into it.
 */
export const MarkdownSurface = createContext<string | null>(null);

export const Markdown = memo(function Markdown({
  text: said,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const styles = useStyles();
  // A `show` fence of plain lines is the agent's words, not code.
  const text = useMemo(() => unfenceShow(said), [said]);
  if (!streaming) return <Blocks text={text} />;
  const [done, tail] = splitStable(withoutPartialFence(text));
  return (
    <View style={styles.root}>
      {!!done && <Blocks text={done} />}
      {!!tail.trim() && <Blocks text={tail} />}
    </View>
  );
});

const Blocks = memo(function Blocks({ text }: { text: string }) {
  const styles = useStyles();
  const tokens = useMemo(() => Lexer.lex(text, { gfm: true, breaks: true }), [text]);
  // A redraw (lib/redraw.ts) gives each block new views. A table keeps its own
  // measure and renews what's inside it, so its height never jumps.
  const redraw = useContext(RedrawContext);
  return (
    <View style={styles.root}>
      {tokens.map((t, i) => (
        <Fragment key={t.type === 'table' ? i : `${redraw}:${i}`}>{block(t, i, styles)}</Fragment>
      ))}
    </View>
  );
});

/** The stylesheet in force, handed down the render functions (they aren't components). */
type Styles = ReturnType<typeof useStyles>;

function blocks(tokens: Token[], styles: Styles): ReactNode[] {
  return tokens.map((t, i) => block(t, i, styles)).filter(Boolean);
}

/** Extensions a bare name (no folder) must have to read as a file rather than code. */
const FILE_EXT =
  /\.(md|mdx|txt|pdf|png|jpe?g|gif|webp|svg|heic|json|csv|tsv|tsx?|jsx?|mjs|cjs|html?|css|scss|py|rs|go|rb|swift|kt|java|ya?ml|toml|lock|sql|sh|zip|docx?|xlsx?|pptx?|key|pages|numbers|mov|mp4|mp3|wav)$/i;

/**
 * `src/app/page.tsx`, `./notes.md`, `/Users/x/report.pdf`: a file, not a
 * command. A path from `/` or `~/` may have spaces in its folders
 * ("~/Library/Application Support/…", where agents keep their files), so
 * long as it ends in a file name with an extension.
 */
export function looksLikePath(s: string): boolean {
  const t = s.trim();
  if (!t || /\n/.test(t) || /^[a-z]+:\/\//i.test(t) || t.length > 300) return false;
  const rooted = /^(~\/|\/)/.test(t);
  if (/\s/.test(t) && !rooted) return false;
  const seg = rooted ? "[\\w@.+ ()'-]" : '[\\w@.+-]';
  const shape = new RegExp(`^(~|\\.{1,2})?\\/?(${seg}+\\/)*[\\w@+(-]${seg}*\\.[A-Za-z0-9]{1,8}$`);
  if (!shape.test(t)) return false;
  return t.includes('/') || FILE_EXT.test(t);
}

/** A path written in plain words (not in code): from `~/` or `/Users/`, no spaces. */
export const BARE_PATH =
  /(?:~|\/Users\/[\w.-]+)\/(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z0-9]{1,8}/g;

/** What a missing path says, as on the desk. */
export const PATH_MISSING = 'Not found on this Mac';

/**
 * Every path in a reply is one look: a monospace chip, the code tint, no
 * underline (the desk's one-chip rule, Chat UI's 8a0bfec76). A path that
 * opens is a link; one outside the allowlist is the same chip with nothing
 * to tap; one that's missing is the chip struck through and muted.
 */
function PathText({ path, children }: { path: string; children: ReactNode }) {
  const comp = useComputer();
  const styles = useStyles();
  const open = useContext(PathContext);
  const kinds = useContext(PathKinds);
  const kind = kinds?.get(path.trim());
  if (!open) return <>{children}</>;
  if (kind === 'missing') {
    return (
      <Text
        style={styles.pathChipMissing}
        accessibilityRole="text"
        accessibilityLabel={`${path}, ${PATH_MISSING.toLowerCase()}`}
      >
        {children}
      </Text>
    );
  }
  if (kind === 'outside') {
    return (
      <Text style={styles.pathChip} accessibilityRole="text">
        {children}
      </Text>
    );
  }
  return (
    <Text
      style={styles.pathChip}
      onPress={() => open(path)}
      accessibilityRole="link"
      accessibilityHint={`Opens the file from ${comp.your}`}
    >
      {children}
    </Text>
  );
}

function block(t: Token, key: number, styles: Styles): ReactNode {
  switch (t.type) {
    case 'space':
      return null;
    case 'heading': {
      const h = t as Tokens.Heading;
      const size = h.depth <= 1 ? type.heading : h.depth === 2 ? type.title : type.read;
      return (
        <Text
          maxFontSizeMultiplier={READ_MAX_SCALE}
          key={key}
          style={[styles.p, styles.heading, { fontSize: size, lineHeight: lineHeight(size, 1.35) }]}
        >
          {inline(h.tokens, styles)}
        </Text>
      );
    }
    case 'paragraph':
      return (
        <Text maxFontSizeMultiplier={READ_MAX_SCALE} key={key} style={styles.p}>
          {inline((t as Tokens.Paragraph).tokens, styles)}
        </Text>
      );
    case 'text': {
      const tt = t as Tokens.Text;
      return (
        <Text maxFontSizeMultiplier={READ_MAX_SCALE} key={key} style={styles.p}>
          {tt.tokens ? inline(tt.tokens, styles) : tt.text}
        </Text>
      );
    }
    case 'code':
      return <CodeBlock key={key} code={(t as Tokens.Code).text} lang={(t as Tokens.Code).lang} />;
    case 'blockquote':
      return (
        <View key={key} style={styles.quote}>
          {blocks((t as Tokens.Blockquote).tokens, styles)}
        </View>
      );
    case 'list':
      return <List key={key} list={t as Tokens.List} />;
    case 'table':
      return <Table key={key} table={t as Tokens.Table} />;
    case 'hr':
      return <View key={key} style={styles.hr} />;
    case 'html':
      return (
        <Text maxFontSizeMultiplier={READ_MAX_SCALE} key={key} style={styles.p}>
          {(t as Tokens.HTML).text.trim()}
        </Text>
      );
    default:
      return 'raw' in t ? (
        <Text maxFontSizeMultiplier={READ_MAX_SCALE} key={key} style={styles.p}>
          {t.raw}
        </Text>
      ) : null;
  }
}

function inline(tokens: Token[] | undefined, styles: Styles): ReactNode[] {
  if (!tokens) return [];
  return tokens.map((t, i) => {
    switch (t.type) {
      case 'strong':
        return (
          <Text key={i} style={styles.strong}>
            {inline((t as Tokens.Strong).tokens, styles)}
          </Text>
        );
      case 'em':
        return (
          <Text key={i} style={styles.em}>
            {inline((t as Tokens.Em).tokens, styles)}
          </Text>
        );
      case 'del':
        return (
          <Text key={i} style={styles.del}>
            {inline((t as Tokens.Del).tokens, styles)}
          </Text>
        );
      case 'codespan': {
        const code = decode((t as Tokens.Codespan).text);
        const span = (
          <Text key={i} style={styles.codespan}>
            {code}
          </Text>
        );
        return looksLikePath(code) ? (
          <PathText key={i} path={code}>
            {span}
          </PathText>
        ) : (
          span
        );
      }
      case 'link': {
        const l = t as Tokens.Link;
        if (looksLikePath(l.href)) {
          return (
            <PathText key={i} path={l.href}>
              {inline(l.tokens, styles)}
            </PathText>
          );
        }
        const safe = /^https?:\/\//i.test(l.href);
        return (
          <Text
            key={i}
            style={safe ? styles.link : undefined}
            onPress={safe ? () => void Linking.openURL(l.href) : undefined}
          >
            {inline(l.tokens, styles)}
          </Text>
        );
      }
      case 'image':
        return <Text key={i}>{(t as Tokens.Image).text}</Text>;
      case 'br':
        return '\n';
      case 'text': {
        const tt = t as Tokens.Text;
        return tt.tokens ? (
          <Text key={i}>{inline(tt.tokens, styles)}</Text>
        ) : (
          <BarePaths key={i} text={decode(tt.text)} />
        );
      }
      case 'escape':
        return (t as Tokens.Escape).text;
      default:
        return 'raw' in t ? t.raw : null;
    }
  });
}

/** marked escapes entities in text tokens; the screen wants the characters. */
const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

function List({ list, depth = 0 }: { list: Tokens.List; depth?: number }) {
  const styles = useStyles();
  const start = typeof list.start === 'number' ? list.start : 1;
  // The widest number plus its dot, so every number's text starts at the same place.
  const markerWidth = (String(start + list.items.length - 1).length + 1) * 9;
  return (
    <View style={styles.list}>
      {list.items.map((item, i) => (
        <View key={i} style={styles.item}>
          <Text
            maxFontSizeMultiplier={READ_MAX_SCALE}
            style={[
              styles.p,
              styles.bullet,
              // Numbers in one tight column, right-aligned; a dot only as wide as itself.
              list.ordered && { minWidth: markerWidth, textAlign: 'right' },
            ]}
          >
            {item.task ? (item.checked ? '☑' : '☐') : list.ordered ? `${start + i}.` : '•'}
          </Text>
          <View style={styles.itemBody}>
            {item.tokens.map((t, j) =>
              t.type === 'list' ? (
                <List key={j} list={t as Tokens.List} depth={depth + 1} />
              ) : (
                block(t, j, styles)
              )
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

function Table({ table }: { table: Tokens.Table }) {
  const styles = useStyles();
  const colors = useColors();
  const surface = useContext(MarkdownSurface) ?? colors.surfaceApp;
  const [available, setAvailable] = useState(0);
  const redraw = useContext(RedrawContext);
  // Columns sized from their longest cell, so every row lines up.
  const widths = table.header.map((h, c) => {
    const longest = Math.max(h.text.length, ...table.rows.map((r) => r[c]?.text.length ?? 0));
    return Math.min(260, Math.max(64, longest * 7.5 + space.lg * 2));
  });
  // Figures right-aligned with tabular digits, as on the desk (`columnAlign`):
  // a column whose body is all figures, unless the author aligned it.
  const align = columnAlign(
    table.align,
    table.rows.map((r) => r.map((cell) => cell.text))
  );
  const row = (cells: Tokens.TableCell[], header: boolean, key: number) => (
    <View key={key} style={[styles.tr, header && styles.th]}>
      {cells.map((cell, c) => (
        <View
          key={c}
          style={[
            styles.td,
            // The last column takes what's left, so a narrow table still fills the measure.
            c === cells.length - 1 ? { minWidth: widths[c], flexGrow: 1 } : { width: widths[c] },
          ]}
        >
          <Text
            maxFontSizeMultiplier={READ_MAX_SCALE}
            style={[
              styles.cell,
              header && styles.strong,
              align[c] === 'right' && styles.figures,
              align[c] === 'center' && { textAlign: 'center' },
            ]}
          >
            {inline(cell.tokens, styles)}
          </Text>
        </View>
      ))}
    </View>
  );
  const measure = (e: LayoutChangeEvent) => setAvailable(Math.floor(e.nativeEvent.layout.width));
  if (stacksAt(widths, available)) {
    return (
      <View onLayout={measure} testID="table-stacked" style={styles.stack}>
        {table.rows.map((r, i) => (
          <View key={`${redraw}:${i}`} style={[styles.stackRow, i > 0 && styles.stackDivided]}>
            <Text maxFontSizeMultiplier={READ_MAX_SCALE} style={[styles.cell, styles.strong]}>
              {inline(r[0]?.tokens ?? [], styles)}
            </Text>
            {table.header.slice(1).map((h, c) => (
              <View key={c} style={styles.stackPair}>
                <Text
                  maxFontSizeMultiplier={READ_MAX_SCALE}
                  style={[styles.cell, styles.stackLabel]}
                >
                  {inline(h.tokens, styles)}
                </Text>
                <Text
                  maxFontSizeMultiplier={READ_MAX_SCALE}
                  style={[styles.cell, styles.stackValue]}
                >
                  {r[c + 1]?.tokens.length ? inline(r[c + 1].tokens, styles) : '–'}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </View>
    );
  }
  return (
    <View onLayout={measure} testID="table-frame">
      <SideScroll
        indicator={false}
        testID="table-scroll"
        fade={surface}
        style={styles.tableScroll}
        contentContainerStyle={styles.tableFill}
      >
        <View key={redraw} style={styles.table}>
          {row(table.header, true, -1)}
          {table.rows.map((r, i) => row(r, false, i))}
        </View>
      </SideScroll>
    </View>
  );
}

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const colors = useColors();
  const styles = useStyles();
  const [copied, setCopied] = useState(false);
  return (
    <View style={styles.code}>
      <View style={styles.codeHeader}>
        <T variant="caption" color={colors.textMuted}>
          {lang || 'code'}
        </T>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy code"
          hitSlop={14}
          style={({ pressed }) => pressed && PRESSED}
          onPress={() => {
            void Clipboard.setStringAsync(code);
            haptic.success();
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <T
            variant="caption"
            color={copied ? colors.textStrong : colors.textSecondary}
            style={{ fontFamily: fonts.medium }}
          >
            {copied ? 'Copied' : 'Copy'}
          </T>
        </Pressable>
      </View>
      <SideScroll
        testID="code-scroll"
        indicator={false}
        fade={colors.surfacePanel}
        contentContainerStyle={styles.codeBody}
      >
        <Text maxFontSizeMultiplier={READ_MAX_SCALE} style={styles.codeText}>
          {code}
        </Text>
      </SideScroll>
    </View>
  );
}

const bodyOf = (colors: Palette) => ({
  fontFamily: fonts.regular,
  fontSize: type.read,
  lineHeight: lineHeight(type.read, READ_LINE),
  color: colors.textBody,
});

const useBaseStyles = makeStyles((colors) => ({
  // A paragraph apart: a blank line's worth of air between blocks, as Grok sets a reply.
  root: { gap: space.lg },
  p: bodyOf(colors),
  // In an agent's bubble (15 on a 20 line).
  pBubble: {
    ...bodyOf(colors),
    fontSize: type.bubble,
    lineHeight: lineHeight(type.bubble, READ_LINE),
  },
  heading: { fontFamily: fonts.semibold, color: colors.textStrong, marginTop: space.md },
  strong: { fontFamily: fonts.semibold, color: colors.textStrong },
  em: { fontStyle: 'italic' },
  del: { textDecorationLine: 'line-through', color: colors.textSecondary },
  codespan: {
    fontFamily: fonts.mono,
    fontSize: type.body,
    color: colors.textStrong,
    backgroundColor: colors.surfaceControl,
  },
  link: { color: colors.accentFocus, textDecorationLine: 'underline' },
  pathChip: {
    fontFamily: fonts.mono,
    fontSize: type.body,
    color: colors.textStrong,
    backgroundColor: colors.surfaceControl,
    borderRadius: radius.sm,
  },
  pathChipMissing: {
    fontFamily: fonts.mono,
    fontSize: type.body,
    color: colors.textMuted,
    backgroundColor: colors.surfaceControl,
    borderRadius: radius.sm,
    textDecorationLine: 'line-through',
  },
  quote: {
    borderLeftWidth: 2,
    borderLeftColor: colors.borderStrong,
    paddingLeft: space.md,
    gap: space.sm,
  },
  list: { gap: space.sm },
  item: { flexDirection: 'row', gap: space.sm },
  // Wide enough for "10." so a long list's numbers line up with its first.
  bullet: { color: colors.textMuted, minWidth: 10 },
  // Not `flex: 1`: that is flex-basis 0, which React Native's layout (Yoga) counts as
  // zero width when a bubble shrinks to its content, so a reply that was only a list
  // collapsed to its numbers and bullets with no words (Julian's iPhone, 19 Nov;
  // proved against Yoga 3.1). Basis auto gives the text its natural width, and
  // shrink still wraps it at the bubble's maximum.
  itemBody: { flexGrow: 1, flexShrink: 1, gap: space.sm },
  hr: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderStrong,
    marginVertical: space.sm,
  },
  code: {
    backgroundColor: colors.surfacePanel,
    borderRadius: radius.inner,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderDefault,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  codeBody: { padding: space.md },
  codeText: {
    fontFamily: fonts.mono,
    fontSize: type.small,
    lineHeight: lineHeight(type.small, 1.5),
    color: colors.textPrimary,
  },
  tableScroll: { flexGrow: 0 },
  stack: {
    borderRadius: radius.inner,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderDefault,
  },
  stackRow: { paddingHorizontal: space.md, paddingVertical: space.sm, gap: space['2xs'] },
  stackDivided: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderDefault,
  },
  stackPair: { flexDirection: 'row', gap: space.sm },
  stackLabel: { width: '38%', flexShrink: 0, color: colors.textSecondary },
  // Natural width, as `itemBody` (flex: 1 is basis 0: a table-only reply would shrink to its labels).
  stackValue: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  tableFill: { minWidth: '100%' },
  table: {
    flexGrow: 1,
    overflow: 'hidden',
    borderRadius: radius.inner,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderDefault,
  },
  tr: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderDefault,
  },
  th: { backgroundColor: alpha(colors.textStrong, 0.03) },
  td: { paddingHorizontal: space.md, paddingVertical: space.sm },
  cell: { ...bodyOf(colors), fontSize: type.small, lineHeight: lineHeight(type.small, 1.45) },
  figures: { textAlign: 'right', fontVariant: ['tabular-nums'] },
}));

/** True inside an agent's bubble: its words are set at the bubble's size. */
export const BubbleSize = createContext(false);

function useStyles() {
  const base = useBaseStyles();
  const bubble = useContext(BubbleSize);
  return useMemo(() => (bubble ? { ...base, p: base.pBubble } : base), [base, bubble]);
}
