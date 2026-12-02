/**
 * The blocks that ask: quick-reply choices, a comparison's "Pick this", and
 * a short form. Each answer is the user's own message (`Answering.reply`):
 * neutral buttons, never the agent's colour. Once the chat has an answer
 * after the message, they hold still and show which one it was.
 */

import {
  badNumbers,
  formReply,
  missingFields,
  pickedReply,
  type ChoiceOption,
  type ChoicesBlock,
  type ComparisonBlock,
  type FormBlock,
  type FormField,
  type FormValues,
} from '@shipstudio/companion-protocol';
import DateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { makeStyles, useAppearance, useColors } from '../../lib/appearance';
import {
  CHIP_H,
  fonts,
  iconSize,
  lineHeight,
  PRESSED,
  radius,
  space,
  tapSlop,
  type,
} from '../../lib/theme';
import { Card } from '../surfaces';
import { Button, Icon, T } from '../ui';

/** Whether and how this block may answer. */
export interface Answering {
  /** Taps send (or stage): the chat is the agent's own, and nothing has answered yet. */
  live: boolean;
  /** What the user said after the message, if anything. */
  answer: string | null;
  reply: (text: string) => void;
  /**
   * "Not now" on one of the Chief's queued decisions: parked on the Mac,
   * nothing sent or picked. Absent where the Mac doesn't serve it.
   */
  later?: () => Promise<unknown>;
}

/** Under a queued decision: what Not now does, and doesn't (the desk's words). */
export const NOT_NOW_LINE =
  'Not now keeps this open. Nothing is sent, published or spent until you pick.';

/* ---- Choices ------------------------------------------------------------------- */

export function BlockChoices({
  block,
  answering,
  chief,
}: {
  block: ChoicesBlock;
  answering: Answering;
  /** In the Chief's own chat: one question is the Chief's choice card. */
  chief?: boolean;
}) {
  if (block.questions?.length) return <BlockQuestionsText block={block} answering={answering} />;
  if (chief && !block.bare) return <ChiefChoice block={block} answering={answering} />;
  return <OneChoice block={block} answering={answering} />;
}

export const CHIEF_CHOICE_EYEBROW = 'Chief needs a choice';
export const CHIEF_PICK = 'Chief’s pick';

/** The Chief's pick first, the rest in the order given (the Mac sorts too; an older one may not). */
export function pickFirst(options: readonly ChoiceOption[]): ChoiceOption[] {
  const pick = options.findIndex((o) => o.recommended);
  if (pick <= 0) return [...options];
  return [options[pick], ...options.slice(0, pick), ...options.slice(pick + 1)];
}

/** The line under an option: its example, else its description as written. */
export function exampleLine(option: ChoiceOption): string | null {
  const example = option.example?.trim();
  if (example) return `Example: ${example}`;
  return option.description?.trim() || null;
}

const OTHER = -1;

/**
 * The Chief's choice card (1.1.3, the desk's `BlockChiefChoice`): one
 * question, the Chief's pick first and already selected, each option a radio
 * row with an "Example: …" line under it, and "Other" as a field of its own,
 * always last. Choose sends what's selected as your message; Not now parks a
 * queued decision (nothing picked, sent, published or spent).
 */
function ChiefChoice({ block, answering }: { block: ChoicesBlock; answering: Answering }) {
  const colors = useColors();
  const styles = useStyles();
  const options = pickFirst(block.options);
  const hasPick = options[0]?.recommended === true;
  const [selected, setSelected] = useState<number | null>(hasPick ? 0 : null);
  const [other, setOther] = useState('');
  const [parked, setParked] = useState(false);
  const eyebrow = block.ownerName
    ? `${CHIEF_CHOICE_EYEBROW} · for ${block.ownerName}`
    : CHIEF_CHOICE_EYEBROW;
  const head = (
    <View style={styles.chiefHead}>
      <T variant="caption" color={colors.textMuted} style={styles.kicker}>
        {eyebrow}
      </T>
      {!!block.question && (
        <T variant="headline" color={colors.textStrong} accessibilityRole="header">
          {block.question}
        </T>
      )}
    </View>
  );

  if (answering.answer != null) {
    const picked = pickedReply(
      options.map((o) => o.reply),
      answering.answer
    );
    return (
      <Card icon="questionmark.circle" title={block.question ?? ''} hideHead testID="chief-choice">
        {head}
        <View style={styles.chiefAnswer} testID="chief-choice-answer">
          <Icon name="checkmark" size={iconSize.body} color={colors.textStrong} />
          <T variant="subhead" color={colors.textStrong} style={styles.flex}>
            {picked >= 0 ? options[picked].label : answering.answer}
          </T>
        </View>
      </Card>
    );
  }

  const reply =
    selected === OTHER
      ? other.trim()
      : selected != null
        ? (options[selected]?.reply.trim() ?? '')
        : '';
  const choose = () => {
    if (answering.live && reply) answering.reply(reply);
  };
  const notNow = async () => {
    if (!answering.later) return;
    try {
      await answering.later();
      setParked(true);
    } catch {
      // The card stays as it was; nothing was sent either way.
    }
  };
  const off = !answering.live;
  return (
    <Card
      icon="questionmark.circle"
      title={block.question ?? ''}
      hideHead
      testID="chief-choice"
      actions={
        off ? undefined : (
          <>
            {!!block.decision &&
              (parked ? (
                <T variant="small" color={colors.textMuted} testID="block-parked">
                  Parked
                </T>
              ) : (
                !!answering.later && (
                  <Button
                    title="Not now"
                    variant="ghost"
                    onPress={() => void notNow()}
                    testID="block-not-now"
                  />
                )
              ))}
            <Button
              title="Choose"
              variant="answer"
              disabled={!reply}
              onPress={choose}
              testID="chief-choose"
            />
          </>
        )
      }
    >
      {head}
      <T variant="small" color={colors.textSecondary}>
        {hasPick ? 'Pick one. Chief’s pick is first.' : 'Pick one.'}
      </T>
      <View style={styles.choices} accessibilityRole="radiogroup">
        {options.map((o, i) => {
          const on = selected === i;
          const line = exampleLine(o);
          return (
            <Pressable
              key={o.label + i}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: off }}
              disabled={off}
              onPress={() => setSelected(i)}
              style={({ pressed }) => [
                styles.option,
                styles.row,
                on && styles.optionOn,
                pressed && PRESSED,
              ]}
              testID="chief-option"
            >
              <View style={[styles.radio, on && styles.radioOn]} testID="radio-ring">
                {on && <View style={styles.radioDot} testID="chief-option-dot" />}
              </View>
              <View style={[styles.flex, styles.optionText]}>
                <View style={styles.optionHead}>
                  <T variant="subhead" color={colors.textStrong} style={styles.shrink}>
                    {o.label}
                  </T>
                  {o.recommended && i === 0 && (
                    <View style={styles.tag} testID="chief-pick">
                      <T variant="caption" color={colors.textPrimary}>
                        {CHIEF_PICK}
                      </T>
                    </View>
                  )}
                </View>
                {!!line && (
                  <T variant="small" color={colors.textSecondary}>
                    {line}
                  </T>
                )}
                {!!o.why && (
                  <T variant="small" color={colors.textSecondary}>
                    {`Why: ${o.why}`}
                  </T>
                )}
              </View>
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="radio"
          accessibilityLabel="Other"
          accessibilityState={{ checked: selected === OTHER, disabled: off }}
          disabled={off}
          onPress={() => setSelected(OTHER)}
          style={[
            styles.option,
            styles.row,
            styles.otherRow,
            selected === OTHER && styles.optionOn,
          ]}
          testID="chief-other"
        >
          <View
            style={[styles.radio, styles.otherRadio, selected === OTHER && styles.radioOn]}
            testID="radio-ring"
          >
            {selected === OTHER && <View style={styles.radioDot} />}
          </View>
          <TextInput
            value={other}
            onChangeText={setOther}
            onFocus={() => setSelected(OTHER)}
            editable={!off}
            placeholder="Other: type your own answer"
            placeholderTextColor={colors.textMuted}
            style={[styles.input, styles.flex]}
            returnKeyType="send"
            onSubmitEditing={choose}
            accessibilityLabel="Other: your own answer"
            testID="chief-other-input"
          />
        </Pressable>
      </View>
    </Card>
  );
}

/**
 * Several questions in one card: the Mac pages them; here each is read as
 * its question and options, answered by typing (or on the Mac).
 */
function BlockQuestionsText({ block, answering }: { block: ChoicesBlock; answering: Answering }) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <View style={styles.ask}>
      {(block.questions ?? []).map((q, i) => (
        <View key={i} style={styles.options}>
          <T variant="body" color={colors.textBody}>
            {q.question}
            {q.multi ? ' (pick any)' : ''}
          </T>
          {q.options.map((o) => (
            <T key={o.label} variant="body" color={colors.textMuted}>
              {`• ${o.label}${o.recommended ? ' (recommended)' : ''}`}
            </T>
          ))}
        </View>
      ))}
      {answering.answer != null ? (
        <T variant="caption" color={colors.textMuted}>
          Answered
        </T>
      ) : (
        answering.live && (
          <T variant="caption" color={colors.textMuted}>
            Answer on your Mac, or type your reply below
          </T>
        )
      )}
    </View>
  );
}

function OneChoice({ block, answering }: { block: ChoicesBlock; answering: Answering }) {
  if (!block.bare && block.owner && block.ownerName) return <ForAgent block={block} answering={answering} />;
  return <PlainChoice block={block} answering={answering} />;
}

/**
 * The Chief's question for another agent (`chief_decisions.rs`): "Chief · for
 * <agent>", each option a row (its pick first, marked, with why), a field to
 * type or dictate your own, and Not now. A tap or your words go to that
 * agent as yours; the Mac sends them on.
 */
function ForAgent({ block, answering }: { block: ChoicesBlock; answering: Answering }) {
  const colors = useColors();
  const styles = useStyles();
  const [own, setOwn] = useState('');
  const [parked, setParked] = useState(false);
  const picked = pickedReply(
    block.options.map((o) => o.reply),
    answering.answer
  );
  const typed = answering.answer != null && picked < 0 ? answering.answer : null;
  const notNow = async () => {
    if (!answering.later) return;
    try {
      await answering.later();
      setParked(true);
    } catch {
      // The card stays as it was; nothing was sent either way.
    }
  };
  return (
    <View style={styles.ask} testID="block-for-agent">
      <T variant="caption" color={colors.textMuted} style={styles.kicker}>
        {`Chief · for ${block.ownerName}`}
      </T>
      {!!block.question && (
        <T variant="title" color={colors.textStrong}>
          {block.question}
        </T>
      )}
      <View style={styles.choices} accessibilityRole="radiogroup">
        {block.options.map((o, i) => {
          const on = i === picked;
          // Only an answer fills a row: the Chief's pick is its tag, never a
          // filled radio, so an open or parked card never looks answered.
          const marked = on;
          return (
            <Pressable
              key={o.label + i}
              accessibilityRole="radio"
              accessibilityState={{ selected: on, disabled: !answering.live }}
              disabled={!answering.live}
              onPress={() => answering.reply(o.reply)}
              style={({ pressed }) => [
                styles.option,
                styles.row,
                marked && styles.optionOn,
                pressed && PRESSED,
                !answering.live && !on && styles.inputOff,
              ]}
              testID="block-choice"
            >
              <View style={[styles.radio, marked && styles.radioOn]} testID="radio-ring">
                {marked && <View style={styles.radioDot} testID="block-choice-dot" />}
              </View>
              <View style={styles.flex}>
                <View style={styles.optionHead}>
                  <T variant="subhead" color={colors.textStrong}>
                    {o.label}
                  </T>
                  {o.recommended && (
                    <View style={styles.tag}>
                      <T variant="caption" color={colors.textPrimary}>
                        Chief’s pick
                      </T>
                    </View>
                  )}
                </View>
                {!!o.description && (
                  <T variant="small" color={colors.textSecondary}>
                    {o.description}
                  </T>
                )}
                {!!o.why && (
                  <T variant="small" color={colors.textSecondary}>
                    {`Why: ${o.why}`}
                  </T>
                )}
              </View>
            </Pressable>
          );
        })}
        {typed != null ? (
          <View style={[styles.option, styles.row, styles.optionOn]}>
            <Icon name="checkmark" size={iconSize.body} color={colors.textStrong} />
            <T variant="subhead" color={colors.textStrong} style={styles.flex}>
              {typed}
            </T>
          </View>
        ) : (
          answering.live && (
            <View style={[styles.option, styles.row]}>
              <TextInput
                value={own}
                onChangeText={setOwn}
                placeholder="Other: type or dictate your own"
                placeholderTextColor={colors.textMuted}
                style={[styles.input, styles.flex]}
                returnKeyType="send"
                onSubmitEditing={() => own.trim() && answering.reply(own.trim())}
                accessibilityLabel="Your own answer"
                testID="block-choice-own"
              />
              {!!own.trim() && (
                <Button title="Send" variant="answer" onPress={() => answering.reply(own.trim())} />
              )}
            </View>
          )
        )}
      </View>
      {answering.live && !!block.decision && (
        <>
          <T variant="small" color={colors.textMuted}>
            {NOT_NOW_LINE}
          </T>
          {parked ? (
            <T variant="small" color={colors.textMuted} style={styles.later}>
              Parked
            </T>
          ) : (
            !!answering.later && (
              <Button
                title="Not now"
                variant="ghost"
                onPress={() => void notNow()}
                style={styles.later}
                testID="block-not-now"
              />
            )
          )}
        </>
      )}
    </View>
  );
}

function PlainChoice({ block, answering }: { block: ChoicesBlock; answering: Answering }) {
  const colors = useColors();
  const styles = useStyles();
  const picked = pickedReply(
    block.options.map((o) => o.reply),
    answering.answer
  );
  return (
    <View style={styles.ask}>
      {!!block.question && (
        <T variant="body" color={colors.textBody}>
          {block.question}
        </T>
      )}
      <View style={styles.choices} accessibilityRole="radiogroup">
        {block.options.map((o, i) => {
          const on = i === picked;
          return (
            <Button
              key={o.label + i}
              title={o.label}
              variant={on ? 'answer' : 'outline'}
              lines={3}
              icon={on ? 'checkmark' : undefined}
              disabled={!answering.live && !on}
              accessibilityState={{ selected: on, disabled: !answering.live }}
              onPress={answering.live ? () => answering.reply(o.reply) : undefined}
              // A choice reads as a row of a list, left-aligned, one per line:
              // side by side they wrapped raggedly and read as a menu to finish.
              style={styles.choice}
              testID="block-choice"
            />
          );
        })}
      </View>
      {answering.live && !block.bare && (
        <T variant="caption" color={colors.textMuted}>
          Or type your own reply below
        </T>
      )}
    </View>
  );
}

/* ---- Comparison ---------------------------------------------------------------- */

export function BlockComparison({
  block,
  answering,
}: {
  block: ComparisonBlock;
  answering: Answering;
}) {
  const colors = useColors();
  const styles = useStyles();
  const picked = pickedReply(
    block.options.map((o) => o.reply),
    answering.answer
  );
  return (
    <View style={styles.options}>
      {block.options.map((o, i) => {
        const on = i === picked;
        return (
          <View
            key={o.name + i}
            style={[styles.option, on && styles.optionOn]}
            testID="comparison-option"
          >
            <View style={styles.optionHead}>
              <T variant="title" color={colors.textStrong} style={styles.flex}>
                {o.name}
              </T>
              {o.recommended && (
                <View style={styles.tag}>
                  <T
                    variant="caption"
                    color={colors.textPrimary}
                    style={{ fontFamily: fonts.medium }}
                  >
                    Recommended
                  </T>
                </View>
              )}
            </View>
            {!!o.summary && (
              <T variant="small" color={colors.textSecondary}>
                {o.summary}
              </T>
            )}
            {!!o.facts?.length && (
              <View style={styles.optionFacts}>
                {o.facts.map((f, k) => (
                  <View key={f.label + k} style={styles.optionFact}>
                    <T variant="caption" color={colors.textMuted}>
                      {f.label}
                    </T>
                    <T variant="subhead" color={colors.textStrong}>
                      {f.value}
                    </T>
                  </View>
                ))}
              </View>
            )}
            {o.pros.map((p, k) => (
              <View key={`p${k}`} style={styles.point} accessible accessibilityLabel={`Pro: ${p}`}>
                <View style={styles.pointIcon}>
                  <Icon name="checkmark" size={iconSize.inline} color={colors.accentSuccess} />
                </View>
                <T variant="small" color={colors.textPrimary} style={styles.flex}>
                  {p}
                </T>
              </View>
            ))}
            {o.cons.map((c, k) => (
              <View key={`c${k}`} style={styles.point} accessible accessibilityLabel={`Con: ${c}`}>
                <View style={styles.pointIcon}>
                  <Icon name="minus.circle" size={iconSize.inline} color={colors.textMuted} />
                </View>
                <T variant="small" color={colors.textSecondary} style={styles.flex}>
                  {c}
                </T>
              </View>
            ))}
            {on ? (
              <View style={styles.picked} testID="comparison-picked">
                <Icon name="checkmark" size={iconSize.inline} color={colors.textStrong} />
                <T variant="subhead" color={colors.textStrong}>
                  Picked
                </T>
              </View>
            ) : answering.live ? (
              <Button
                title="Pick this"
                variant={o.recommended ? 'answer' : 'outline'}
                accessibilityLabel={`Pick ${o.name}`}
                onPress={() => answering.reply(o.reply)}
                style={styles.pick}
                testID="comparison-pick"
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/* ---- Form ---------------------------------------------------------------------- */

const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const dayOf = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
};

export function BlockForm({ block, answering }: { block: FormBlock; answering: Answering }) {
  const colors = useColors();
  const styles = useStyles();
  const [values, setValues] = useState<FormValues>({});
  const [tried, setTried] = useState(false);
  const missing = missingFields(block, values);
  const bad = badNumbers(block, values);
  const wrong = new Set([...missing, ...bad]);
  const set = (id: string, v: string) => setValues((s) => ({ ...s, [id]: v }));
  const submit = () => {
    setTried(true);
    if (wrong.size) return;
    answering.reply(formReply(block, values));
  };
  const answered = answering.answer != null;
  return (
    <View style={styles.form}>
      {block.fields.map((f) => (
        <Field
          key={f.id}
          field={f}
          value={values[f.id] ?? ''}
          onChange={(v) => set(f.id, v)}
          editable={answering.live}
          error={
            tried && wrong.has(f.id)
              ? bad.includes(f.id)
                ? 'A number, please'
                : 'Needed'
              : undefined
          }
        />
      ))}
      {tried && wrong.size > 0 && (
        <T variant="small" color={colors.accentErrorLight} accessibilityLiveRegion="polite">
          {missing.length
            ? `Fill in ${block.fields
                .filter((f) => missing.includes(f.id))
                .map((f) => f.label)
                .join(', ')} first.`
            : 'Check the numbers.'}
        </T>
      )}
      {answered ? (
        <View style={styles.sent}>
          <Icon name="checkmark" size={iconSize.inline} color={colors.textMuted} />
          <T variant="small" color={colors.textMuted}>
            Sent
          </T>
        </View>
      ) : (
        <Button
          title={block.submit}
          variant="answer"
          disabled={!answering.live}
          onPress={submit}
          style={styles.submit}
          testID="form-submit"
        />
      )}
    </View>
  );
}

function Field({
  field,
  value,
  onChange,
  editable,
  error,
}: {
  field: FormField;
  value: string;
  onChange: (v: string) => void;
  editable: boolean;
  error?: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const appearance = useAppearance();
  const label = `${field.label}${field.required ? '' : ' (optional)'}`;
  return (
    <View style={styles.field}>
      <View style={styles.fieldHead}>
        <T variant="small" color={colors.textSecondary} style={{ fontFamily: fonts.medium }}>
          {field.label}
        </T>
        {!field.required && (
          <T variant="caption" color={colors.textMuted}>
            Optional
          </T>
        )}
        {!!error && (
          <T variant="caption" color={colors.accentErrorLight} style={styles.fieldError}>
            {error}
          </T>
        )}
      </View>
      {field.type === 'choice' ? (
        <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={label}>
          {(field.options ?? []).map((o) => {
            const on = value === o;
            return (
              <Pressable
                key={o}
                accessibilityRole="radio"
                accessibilityState={{ selected: on, disabled: !editable }}
                hitSlop={tapSlop(CHIP_H)}
                disabled={!editable}
                onPress={() => onChange(on ? '' : o)}
                style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && PRESSED]}
                testID="form-chip"
              >
                <T
                  variant="small"
                  color={on ? colors.onSelectedFill : colors.textPrimary}
                  style={on ? { fontFamily: fonts.medium } : undefined}
                >
                  {o}
                </T>
              </Pressable>
            );
          })}
        </View>
      ) : field.type === 'date' ? (
        <DateField
          value={value}
          onChange={onChange}
          editable={editable}
          label={label}
          placeholder={field.placeholder}
        />
      ) : (
        <TextInput
          value={value}
          onChangeText={onChange}
          editable={editable}
          accessibilityLabel={label}
          placeholder={field.placeholder}
          placeholderTextColor={colors.textMuted}
          keyboardType={field.type === 'number' ? 'decimal-pad' : 'default'}
          multiline={field.type === 'long_text'}
          keyboardAppearance={appearance}
          style={[
            styles.input,
            field.type === 'long_text' && styles.inputLong,
            !!error && { borderColor: colors.accentErrorLight },
            !editable && styles.inputOff,
          ]}
          testID={`form-field-${field.id}`}
        />
      )}
    </View>
  );
}

function DateField({
  value,
  onChange,
  editable,
  label,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  editable: boolean;
  label: string;
  placeholder?: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  const appearance = useAppearance();
  const picked = (_: DateTimePickerEvent, date?: Date) => {
    if (date) onChange(isoDay(date));
  };
  const shown = value
    ? dayOf(value)
        .toDateString()
        .replace(/^(\w{3}) (\w{3}) 0?(\d+) (\d{4})$/, '$1, $3 $2 $4')
    : (placeholder ?? 'Choose a date');
  if (Platform.OS === 'ios' && value) {
    return (
      <DateTimePicker
        value={dayOf(value)}
        mode="date"
        display="compact"
        onChange={picked}
        disabled={!editable}
        themeVariant={appearance}
        accessibilityLabel={`${label}, ${shown}`}
        style={styles.datePicker}
      />
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value ? shown : 'not chosen'}`}
      disabled={!editable}
      onPress={() => {
        const now = value ? dayOf(value) : new Date();
        if (Platform.OS === 'android')
          DateTimePickerAndroid.open({ value: now, mode: 'date', onChange: picked });
        else onChange(isoDay(now));
      }}
      style={({ pressed }) => [
        styles.input,
        styles.dateButton,
        !editable && styles.inputOff,
        pressed && PRESSED,
      ]}
      testID="form-date"
    >
      <Icon name="calendar" size={iconSize.body} color={colors.textMuted} />
      <T variant="body" color={value ? colors.textBody : colors.textMuted}>
        {shown}
      </T>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  flex: { flex: 1 },
  ask: { gap: space.sm },
  choices: { gap: space.sm },
  choice: { alignSelf: 'stretch', justifyContent: 'flex-start', paddingHorizontal: space.lg },
  options: { gap: space.sm },
  option: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.inner,
    backgroundColor: colors.surfaceApp,
    borderWidth: 1,
    borderColor: colors.borderDefault,
  },
  optionOn: { borderColor: colors.borderStrong },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  kicker: { textTransform: 'uppercase', letterSpacing: space['3xs'] },
  radio: {
    width: iconSize.body,
    height: iconSize.body,
    marginTop: space['2xs'],
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.radioBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: colors.textStrong },
  radioDot: {
    width: iconSize.body / 2,
    height: iconSize.body / 2,
    borderRadius: radius.pill,
    backgroundColor: colors.textStrong,
  },
  later: { alignSelf: 'flex-end' },
  chiefHead: { gap: space['2xs'] },
  chiefAnswer: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  optionText: { gap: space['2xs'] },
  shrink: { flexShrink: 1 },
  otherRow: { alignItems: 'center', paddingVertical: space.sm },
  otherRadio: { marginTop: 0 },
  optionHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  tag: {
    paddingHorizontal: space.sm,
    paddingVertical: space['2xs'],
    borderRadius: radius.tag,
    backgroundColor: colors.surfaceControl,
  },
  optionFacts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg, rowGap: space.xs },
  optionFact: { gap: space['2xs'] },
  point: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  pointIcon: { height: lineHeight(type.small), justifyContent: 'center' },
  picked: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    minHeight: 44,
    marginTop: space.xs,
  },
  pick: { marginTop: space.xs },
  form: { gap: space.md },
  field: { gap: space.xs },
  fieldHead: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  fieldError: { marginLeft: 'auto' },
  input: {
    minHeight: 44,
    fontFamily: fonts.regular,
    fontSize: type.body,
    color: colors.textBody,
    backgroundColor: colors.inputFill,
    borderRadius: radius.inner,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.inputBorder,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  inputLong: { minHeight: 88, textAlignVertical: 'top' },
  inputOff: { opacity: 0.7 },
  dateButton: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  datePicker: { alignSelf: 'flex-start' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: CHIP_H,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: colors.borderStrong,
  },
  chipOn: { backgroundColor: colors.selectedFill, borderColor: colors.selectedFill },
  sent: { flexDirection: 'row', alignItems: 'center', gap: space.xs, alignSelf: 'flex-end' },
  submit: { alignSelf: 'flex-end' },
}));
