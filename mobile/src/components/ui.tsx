/**
 * The few primitives every screen shares: text in the type scale, the
 * semantic button family (primary / secondary / ghost / danger, as on the
 * desktop), an icon (SF Symbol on iOS, Material Symbol on Android), and the
 * status dot. Every control is at least 44pt to touch, whatever it draws.
 */

import { SymbolView } from 'expo-symbols';
import { createContext, useContext, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {
  alpha,
  catchUp,
  chromeScale,
  depthOf,
  fonts,
  iconSize,
  KEY_TRAVEL,
  keycapShadow,
  lineHeight,
  PILL_DOT,
  PILL_WASH,
  PRESSED,
  radius,
  READ_LINE,
  READ_MAX_SCALE,
  space,
  track,
  tracking,
  type,
  type Palette,
} from '../lib/theme';
import { makeStyles, useColors } from '../lib/appearance';
import type { Tone } from '../lib/connection';
import { useAccent, useAnswerAccent } from '../lib/accent';
import { haptic } from '../lib/haptics';
import { MATERIAL, type SFName } from '../lib/icons';
import { qaScaled, QA_FONT_SCALE } from '../lib/qaFontScale';
import { useApp } from '../lib/store';

/** Ripple for Android presses; iOS uses its pressed tints. */
export function useRipple() {
  const colors = useColors();
  return { color: alpha(colors.textStrong, 0.08) };
}

/** Increase Contrast: each step of grey reads one step stronger (brighter in dark, darker in light). */
const stronger = new Map<Palette, Record<string, string>>();
function strongerOf(colors: Palette): Record<string, string> {
  let map = stronger.get(colors);
  if (!map) {
    map = {
      [colors.textMuted]: colors.textSecondary,
      [colors.textSecondary]: colors.textPrimary,
      [colors.textPrimary]: colors.textStrong,
    };
    stronger.set(colors, map);
  }
  return map;
}

/**
 * Hierarchy is carried by weight, not colour: a name or a card's title is
 * `headline` (16 semibold) over a `small` secondary line, and metadata is a
 * muted `caption`. One coloured element per row at most, never a whole line.
 */
type Variant =
  | 'body'
  | 'read'
  | 'small'
  | 'caption'
  | 'label'
  | 'subhead'
  | 'headline'
  | 'title'
  | 'display'
  | 'mono';

/** Built through makeStyles, so a change of Settings → Text size rebuilds them at the new sizes. */
const useVariants = makeStyles(() => ({
  body: { fontFamily: fonts.regular, fontSize: type.body, lineHeight: lineHeight(type.body, 1.5) },
  small: { fontFamily: fonts.regular, fontSize: type.small, lineHeight: lineHeight(type.small) },
  label: {
    fontFamily: fonts.regular,
    fontSize: type.label,
    lineHeight: lineHeight(type.label),
  },
  caption: {
    fontFamily: fonts.regular,
    fontSize: type.caption,
    lineHeight: lineHeight(type.caption),
  },
  subhead: {
    fontFamily: fonts.medium,
    fontSize: type.subhead,
    lineHeight: lineHeight(type.subhead, 1.3),
    letterSpacing: track(type.subhead, tracking.subhead),
  },
  headline: {
    fontFamily: fonts.semibold,
    fontSize: type.subhead,
    lineHeight: lineHeight(type.subhead, 1.375),
    letterSpacing: track(type.subhead, tracking.headline),
  },
  title: {
    fontFamily: fonts.semibold,
    fontSize: type.title,
    lineHeight: lineHeight(type.title, 1.3),
    letterSpacing: track(type.title, tracking.title),
  },
  display: {
    fontFamily: fonts.semibold,
    fontSize: type.display,
    lineHeight: lineHeight(type.display, 1.25),
    letterSpacing: track(type.display, tracking.display),
  },
  mono: { fontFamily: fonts.mono, fontSize: type.small, lineHeight: lineHeight(type.small, 1.5) },
  read: {
    fontFamily: fonts.regular,
    fontSize: type.read,
    lineHeight: lineHeight(type.read, READ_LINE),
  },
}));

export function T({
  variant = 'body',
  color,
  style,
  ...rest
}: TextProps & { variant?: Variant; color?: string }) {
  const colors = useColors();
  const variants = useVariants();
  const high = useApp((s) => s.highContrast);
  const ink = color ?? colors.textPrimary;
  const own = [variants[variant], { color: (high && strongerOf(colors)[ink]) || ink }, style];
  return (
    <Text
      // Words reflow with Dynamic Type, up to the reading clamp; chrome passes its own, lower.
      maxFontSizeMultiplier={READ_MAX_SCALE}
      {...rest}
      style={
        QA_FONT_SCALE
          ? [own, qaScaled(StyleSheet.flatten(own), rest.maxFontSizeMultiplier ?? READ_MAX_SCALE)]
          : own
      }
    />
  );
}

/** A toggle flipped: the one tap that earns a haptic by itself. */
export const tap = haptic.select;

/**
 * `answer` is an approval's Allow: filled like a primary, but always the
 * neutral accent (`answerAccent`: near-white in dark, near-black in light),
 * never the agent's colour.
 */
type ButtonVariant = 'primary' | 'answer' | 'secondary' | 'outline' | 'ghost' | 'danger';

type ButtonColors = { bg: string; pressed: string; fg: string; border?: string };

/** Primary takes the accent in scope (lib/accent.tsx); the rest are the palette's. */
const buttonColorsOf = (
  colors: Palette
): Record<Exclude<ButtonVariant, 'primary' | 'answer'>, ButtonColors> => ({
  // Filled neutral, not outlined: beside a filled Allow it reads as the same
  // family of control, as Grok's pair does.
  secondary: {
    bg: colors.surfaceControl,
    pressed: colors.surfaceControlHover,
    fg: colors.textStrong,
  },
  // The quieter of a pair (Discard beside Keep): a line, no fill.
  outline: {
    bg: 'transparent',
    pressed: colors.surfaceControl,
    fg: colors.textStrong,
    border: colors.borderStrong,
  },
  ghost: { bg: 'transparent', pressed: colors.surfaceControl, fg: colors.textSecondary },
  danger: {
    bg: alpha(colors.accentError, 0.12),
    pressed: alpha(colors.accentError, 0.2),
    fg: colors.accentErrorLight,
  },
});

/** Every disabled control, filled or not. */
export const DISABLED_OPACITY = 0.4;
/** Send with nothing to send: fainter than the rest, so it reads as not yet (the composer audit's 30%). */
export const SEND_OFF_OPACITY = 0.3;

/**
 * Inside a screen that is itself the card (Catch up): the chat's cards drop
 * their own surface, border, shadow and padding, and every Button in them is
 * flat (48 tall, 15pt, a 1pt outline), not only the ones that ask for it.
 */
export const FlatCardContext = createContext(false);

export function Button({
  title,
  variant = 'secondary',
  size = 'default',
  busy = false,
  icon,
  style,
  flat: flatOwn = false,
  disabled,
  onPress,
  lines = 1,
  ...rest
}: Omit<PressableProps, 'style' | 'children'> & {
  title: string;
  variant?: ButtonVariant;
  size?: 'default' | 'large' | 'compact';
  busy?: boolean;
  icon?: SFName;
  style?: StyleProp<ViewStyle>;
  /** A choice someone must read in full (a session's options) wraps instead of truncating. */
  lines?: number;
  /** No keycap: a solid fill, no lit edge or shadow (Catch up's buttons). */
  flat?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const ripple = useRipple();
  const accent = useAccent();
  const answer = useAnswerAccent();
  const flatFromCard = useContext(FlatCardContext);
  const flat = flatOwn || flatFromCard;
  const filled = variant === 'primary' || variant === 'answer';
  const a = variant === 'answer' ? answer : accent;
  const off = !!disabled && !busy;
  // One disabled look for every variant: its own, faded. A filled answer that
  // turned a solid grey slab while its outline sibling faded read as the live
  // one of the pair (an offline Allow beside Deny).
  const c: ButtonColors = filled
    ? { bg: a.accent, pressed: a.pressed, fg: a.onAccent }
    : buttonColorsOf(colors)[variant];
  // Flat (Catch up's): 48 tall, 15pt, a 12 corner, a 1pt outline.
  const height = flat ? catchUp.button : size === 'large' ? 50 : size === 'compact' ? 32 : 44;
  // Primary and the answer are keycaps, as on the desk: a lit edge, a short
  // side in the fill's own shade, and a press that travels down by what the
  // side gives up (no scale, so the label never shrinks). Disabled sits flat.
  const depth = depthOf(colors);
  const key = filled && !off && !flat;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: !!(disabled || busy), busy }}
      disabled={disabled || busy}
      onPress={onPress}
      android_ripple={ripple}
      hitSlop={size === 'compact' ? 6 : undefined}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: height,
          ...(flat && { borderWidth: 1 }),
          paddingHorizontal: size === 'compact' ? space.md : space.lg,
          backgroundColor: pressed ? c.pressed : c.bg,
          borderColor: c.border ?? 'transparent',
          opacity: off ? DISABLED_OPACITY : 1,
          transform: key
            ? [{ translateY: pressed ? KEY_TRAVEL : 0 }]
            : [{ scale: pressed ? 0.98 : 1 }],
        },
        key && { boxShadow: keycapShadow(depth, a.side, pressed) },
        style,
      ]}
      {...rest}
    >
      {busy ? (
        <ActivityIndicator size="small" color={c.fg} />
      ) : (
        <>
          {icon && <Icon name={icon} size={iconSize.body} color={c.fg} />}
          <T
            variant={size === 'compact' ? 'small' : 'subhead'}
            color={c.fg}
            numberOfLines={lines}
            maxFontSizeMultiplier={lines > 1 ? 2 : chromeScale}
            style={[
              flat && { fontSize: catchUp.buttonText },
              lines > 1 ? { flexShrink: 1, paddingVertical: space.sm } : undefined,
            ]}
          >
            {title}
          </T>
        </>
      )}
    </Pressable>
  );
}

/**
 * A state, as one calm pill (the desk's StatusPill): a wash of the state's
 * hue, a dot of it, and the words in ordinary ink, so they read whatever the
 * hue. Never the accent; amber is only "needs you" (out of usage resets by
 * itself, so it is neutral).
 */
export type StatusTone = 'running' | 'waiting' | 'out' | 'done' | 'failed' | 'idle';

export function useStatusHue(): Record<StatusTone, string> {
  const colors = useColors();
  return {
    running: colors.statusRunning,
    waiting: colors.accentWarning,
    failed: colors.accentError,
    done: colors.accentSuccess,
    out: colors.textMuted,
    idle: colors.textFaint,
  };
}

export function StatusPill({
  tone,
  label,
  style,
}: {
  tone: StatusTone;
  label: string;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  const styles = useStyles();
  const hue = useStatusHue()[tone];
  return (
    <View style={[styles.pill, { backgroundColor: alpha(hue, PILL_WASH) }, style]}>
      <Dot color={hue} size={PILL_DOT} />
      <T
        variant="caption"
        color={colors.textPrimary}
        numberOfLines={1}
        maxFontSizeMultiplier={chromeScale}
        style={styles.pillLabel}
      >
        {label}
      </T>
    </View>
  );
}

/** Only the sizes in `iconSize`: a 13 or a 15 is a typo in the system, so the type refuses it. */
type IconSize = (typeof iconSize)[keyof typeof iconSize];

/** An SF Symbol on iOS, its Material Symbol on Android; `fallback` if neither exists. */
export function Icon({
  name,
  size = iconSize.body,
  color,
  fallback,
}: {
  name: SFName;
  size?: IconSize;
  color?: string;
  fallback?: ReactNode;
}) {
  const colors = useColors();
  return (
    <Glyph name={name} size={size} color={color ?? colors.textSecondary} fallback={fallback} />
  );
}

function Glyph({
  name,
  size,
  color,
  fallback,
}: {
  name: SFName;
  size: number;
  color: string;
  fallback?: ReactNode;
}) {
  if (Platform.OS === 'ios') {
    return <SymbolView name={name} size={size} tintColor={color} weight="medium" />;
  }
  const material = MATERIAL[name];
  if (!material) return <>{fallback ?? null}</>;
  return (
    <SymbolView
      name={{ android: material as never }}
      size={size}
      tintColor={color}
      fallback={fallback}
    />
  );
}

export function IconButton({
  name,
  label,
  onPress,
  color: tint,
  size = iconSize.button,
  fallback,
  disabled = false,
  compact = false,
}: {
  name: SFName;
  label: string;
  onPress: () => void;
  color?: string;
  size?: IconSize;
  fallback?: string;
  /** Takes no tap while something it would change is already on its way. */
  disabled?: boolean;
  /** 32 pt, a row's action, not the 44 pt bar button. */
  compact?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const ripple = useRipple();
  const color = tint ?? colors.textSecondary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      android_ripple={{ ...ripple, borderless: true, radius: 22 }}
      style={({ pressed }) => [
        styles.iconButton,
        compact && styles.iconButtonCompact,
        pressed && { backgroundColor: colors.surfaceControl },
        disabled && PRESSED,
      ]}
    >
      <Icon name={name} size={size} color={color} fallback={<T color={color}>{fallback}</T>} />
    </Pressable>
  );
}

/** A connection tone's colour in the palette in force. */
export function useToneColor(): Record<Tone, string> {
  const colors = useColors();
  return {
    ok: colors.accentSuccess,
    problem: colors.accentError,
    unknown: colors.textMuted,
    busy: colors.accentWarning,
  };
}

export function Dot({
  color,
  size = 8,
  glow = false,
}: {
  color: string;
  size?: number;
  glow?: boolean;
}) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        ...(glow
          ? {
              shadowColor: color,
              shadowOpacity: 0.7,
              shadowRadius: 4,
              shadowOffset: { width: 0, height: 0 },
            }
          : null),
      }}
    />
  );
}

/**
 * A group's label, as iOS sets it: small capitals over the group, a header
 * to VoiceOver, and grown with Dynamic Type only as far as chrome does.
 */
export function SectionTitle({ title, style }: { title: string; style?: StyleProp<TextStyle> }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <T
      variant="caption"
      color={colors.textMuted}
      style={[styles.sectionTitle, style]}
      maxFontSizeMultiplier={chromeScale}
      accessibilityRole="header"
    >
      {title}
    </T>
  );
}

/** A grouped section on a settings-style screen. */
export function Section({
  title,
  children,
  footer,
}: {
  title?: string;
  children: ReactNode;
  footer?: string;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View style={styles.section}>
      {title && <SectionTitle title={title} />}
      <View style={styles.sectionBody}>{children}</View>
      {footer && (
        <T variant="small" color={colors.textMuted} style={styles.sectionFooter}>
          {footer}
        </T>
      )}
    </View>
  );
}

const LONG_VALUE = 18;

export function Row({
  label,
  value,
  leading,
  onPress,
  last,
  destructive,
  trailing,
  detail,
  disabled,
  selected,
  warning,
}: {
  label: string;
  /** Needs attention (a plan's usage at 90% or its limit): the label in amber. */
  warning?: boolean;
  /** A line under the label saying what it does. */
  detail?: string;
  value?: string;
  leading?: ReactNode;
  onPress?: () => void;
  last?: boolean;
  destructive?: boolean;
  /** A choice in a list of them (a check in `trailing`): said to VoiceOver too. */
  selected?: boolean;
  /** A control in place of the chevron, such as a Switch. */
  trailing?: ReactNode;
  /**
   * An action that can't be taken right now: dimmed, not tappable, still
   * announced as a button. Say why in `detail`.
   */
  disabled?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const ripple = useRipple();
  const action = !!onPress && !disabled;
  const labelColor = disabled
    ? colors.textMuted
    : destructive
      ? colors.accentErrorLight
      : warning
        ? colors.accentWarning
        : colors.textBody;
  // A value too long to sit beside its label goes under it, rather than
  // squeezing the label onto two lines.
  const long = value != null && value.length > LONG_VALUE;
  return (
    <Pressable
      // Only a disabled action is dimmed. A row that is just a fact (Paired ·
      // Nov 9) isn't "dimmed" to VoiceOver, which `disabled` on every row
      // without an onPress made it on iOS.
      disabled={disabled || undefined}
      onPress={action ? onPress : undefined}
      // A row holding its own control (a Switch) with nothing to do itself is
      // not one element: grouped, iOS read "Haptics, Haptics, dimmed" and
      // VoiceOver could never reach the switch to change it.
      accessible={trailing && !action && !disabled ? false : undefined}
      accessibilityRole={action || disabled ? 'button' : undefined}
      accessibilityState={
        disabled ? { disabled: true } : selected != null ? { selected } : undefined
      }
      android_ripple={action ? ripple : undefined}
      style={({ pressed }) => [
        styles.row,
        pressed && action && { backgroundColor: colors.surfaceGroupPressed },
      ]}
    >
      {disabled && leading ? <View style={{ opacity: 0.4 }}>{leading}</View> : leading}
      {detail || long ? (
        <View style={styles.rowText}>
          <T color={labelColor}>{label}</T>
          {!!detail && (
            <T variant="small" color={colors.textMuted}>
              {detail}
            </T>
          )}
          {long && (
            <T variant="small" color={colors.textSecondary}>
              {value}
            </T>
          )}
        </View>
      ) : (
        <T color={labelColor} style={{ flex: 1 }}>
          {label}
        </T>
      )}
      {value != null && !long && (
        <T color={colors.textSecondary} numberOfLines={1} style={styles.rowValue}>
          {value}
        </T>
      )}
      {trailing}
      {action && !destructive && !trailing && (
        <Icon name="chevron.right" size={iconSize.inline} color={colors.textMuted} />
      )}
      {/* Inset from the leading edge, as iOS draws a group's dividers. */}
      {!last && <View style={styles.rowDivider} />}
    </Pressable>
  );
}

/**
 * A sheet's page. Its colour reaches past the bottom of the view, under the
 * home indicator and into the display's rounded corners, so no strip of the
 * native sheet's own background can show below the content as a square band.
 */
export function SheetPage({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.sheetPage}>
      <View pointerEvents="none" style={styles.sheetBleed} />
      {children}
    </View>
  );
}

/** How far a sheet's colour runs past its view: more than any home indicator's inset. */
const SHEET_BLEED = 160;

/** A group's divider, inset from the leading edge as iOS draws it. Put it last in a row. */
export function InsetDivider() {
  const styles = useStyles();
  return <View style={styles.rowDivider} />;
}

/** Mutually exclusive filters, as the desktop's SegmentedControl. */
export function Segmented<V extends string>({
  value,
  options,
  onChange,
  compact = false,
}: {
  value: V;
  /** `count`: how many things wait behind that choice, as a small amber badge. */
  options: { value: V; label: string; count?: number }[];
  onChange: (v: V) => void;
  /** A row's height (32 with its tray), not a page's (40). */
  compact?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.segmented} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.count ? `${o.label}, ${o.count} waiting` : o.label}
            onPress={() => {
              if (!on) tap();
              onChange(o.value);
            }}
            hitSlop={4}
            testID={`segment-${o.value}`}
            style={[styles.segment, compact && styles.segmentCompact, on && styles.segmentOn]}
          >
            <T
              variant="small"
              color={on ? colors.textStrong : colors.textSecondary}
              style={on ? { fontFamily: fonts.semibold } : undefined}
              maxFontSizeMultiplier={chromeScale}
            >
              {o.label}
            </T>
            {!!o.count && (
              <View style={styles.segmentCount} testID={`segment-${o.value}-count`}>
                <T variant="caption" color={colors.onWarning} maxFontSizeMultiplier={chromeScale}>
                  {o.count > 99 ? '99+' : o.count}
                </T>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * A grouped list's surface: the one fill, corner, hairline and lift every
 * group on a sheet shares (Settings, the agent sheet, Conversations, Memory,
 * a routine's runs). Without the hairline a group in light (1.04:1 on the
 * panel) went soft while Settings' groups stayed crisp beside it.
 */
export const groupSurface = (colors: Palette) =>
  ({
    backgroundColor: colors.surfaceGroup,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.cardBorder,
    boxShadow: depthOf(colors).card,
    overflow: 'hidden',
  }) as const;

/**
 * The rhythm of a page whose children sit `gap` apart (a sheet's column):
 * a group's title gets a section's air above it (`xl`) and sits close over
 * the group it names (`sm`); a note under a group sits as close under it.
 * One gap for everything left each title floating halfway between the group
 * before and its own, and a footnote as far from its group as the next one.
 */
export const pageRhythm = (gap: number) =>
  ({
    title: { marginTop: space.xl - gap, marginBottom: space.sm - gap },
    note: { marginTop: space.sm - gap },
  }) as const;

const useStyles = makeStyles((colors) => ({
  // The site's tray and keycap, as the desk's segmented tabs: a recessed
  // tray, and the choice in force a raised key on it. Neutral, never the accent.
  segmented: {
    flexDirection: 'row',
    padding: space['2xs'],
    gap: space['2xs'],
    borderRadius: radius.control,
    backgroundColor: depthOf(colors).trayFill,
    boxShadow: depthOf(colors).tray,
  },
  segment: {
    flex: 1,
    minHeight: 36,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    gap: space.tight,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.inner,
  },
  // How many wait behind a choice: amber, as every "needs you" mark is.
  segmentCount: {
    minWidth: space.lg + space['2xs'],
    paddingHorizontal: space.xs,
    alignItems: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.accentWarning,
  },
  segmentCompact: { minHeight: 28 },
  segmentOn: { backgroundColor: depthOf(colors).keyFill, boxShadow: depthOf(colors).key },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth * 2,
    paddingVertical: space.xs,
    overflow: 'hidden',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    flexShrink: 0,
    gap: space.xs,
    paddingHorizontal: space.sm,
    borderRadius: radius.tag,
  },
  pillLabel: { fontFamily: fonts.medium, flexShrink: 1 },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconButtonCompact: { width: 32, height: 32 },
  section: { marginBottom: space.xl },
  sectionTitle: { marginLeft: space.lg, marginBottom: space.sm },
  // Groups sit on a sheet or a grouped screen (surfacePanel): a fill and the
  // card's hairline, which in light is the site's ring around a white card.
  sectionBody: groupSurface(colors),
  sectionFooter: { marginHorizontal: space.lg, marginTop: space.sm },
  row: {
    minHeight: 48,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  rowText: { flex: 1, gap: space['2xs'] },
  sheetPage: { flex: 1, backgroundColor: colors.surfacePanel },
  sheetBleed: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: -SHEET_BLEED,
    backgroundColor: colors.surfacePanel,
  },
  rowDivider: {
    position: 'absolute',
    left: space.lg,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderDefault,
  },
  rowValue: { maxWidth: '45%', textAlign: 'right' },
}));
