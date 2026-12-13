// One exercise of a group session's shared plan: the same dose fields, presets,
// limits and "multiples of 5" tip as the prescription editor
// (app/therapist/prescription-editor.tsx), plus move up / down / remove.
// Validation is the prescription editor's (validatePrescription).

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { Card } from '@/components/ui/Card';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { FilterChips } from '@/components/ui/FilterChips';
import { InfoNote } from '@/components/ui/InfoNote';
import { MULTIPLES_OF_FIVE_HINT } from '@/lib/boutScores';
import { DEFAULT_DOSE, DOSE_LIMITS, DOSE_PRESETS, type DosePresetKey, presetFor } from '@/lib/dose';
import { colors, spacing, typography } from '@/theme';

export interface ExerciseDraft {
  exerciseId: string;
  code: string;
  name: string;
  sets: string;
  repetitions: string;
  rest: string;
  instructions: string;
}

const PRESET_OPTIONS = (Object.keys(DOSE_PRESETS) as DosePresetKey[]).map((key) => ({
  value: key,
  label: DOSE_PRESETS[key].label,
}));

export function toInt(text: string): number {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
}

// A new plan entry starts from the Standard preset, like a new prescription.
export function newDraft(option: { id: string; code: string; name: string }): ExerciseDraft {
  return {
    exerciseId: option.id,
    code: option.code,
    name: option.name,
    sets: String(DEFAULT_DOSE.sets),
    repetitions: String(DEFAULT_DOSE.repetitions),
    rest: String(DEFAULT_DOSE.restSeconds),
    instructions: '',
  };
}

interface Props {
  index: number;
  count: number;
  draft: ExerciseDraft;
  disabled: boolean;
  onChange: (draft: ExerciseDraft) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}

function Action({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled} hitSlop={8}>
      <Text style={[styles.action, disabled && styles.actionDisabled]}>{label}</Text>
    </Pressable>
  );
}

export function GroupExerciseEditor({ index, count, draft, disabled, onChange, onMove, onRemove }: Props) {
  const set = (patch: Partial<ExerciseDraft>) => onChange({ ...draft, ...patch });
  const selectedPreset = presetFor({ sets: toInt(draft.sets), repetitions: toInt(draft.repetitions), restSeconds: toInt(draft.rest) });
  function applyPreset(key: DosePresetKey) {
    const { dose } = DOSE_PRESETS[key];
    set({ sets: String(dose.sets), repetitions: String(dose.repetitions), rest: String(dose.restSeconds) });
  }

  return (
    <Card>
      <View style={styles.row}>
        <ExerciseThumbnail code={draft.code} name={draft.name} size={48} />
        <Text style={[typography.subheading, styles.flex]}>
          {index + 1}. {draft.name}
        </Text>
      </View>
      <View style={styles.actions}>
        <Action label="Move up" onPress={() => onMove(-1)} disabled={disabled || index === 0} />
        <Action label="Move down" onPress={() => onMove(1)} disabled={disabled || index === count - 1} />
        <Action label="Remove" onPress={onRemove} disabled={disabled} />
      </View>
      <FilterChips options={PRESET_OPTIONS} value={selectedPreset ?? ('' as DosePresetKey)} onChange={applyPreset} />
      <View style={styles.row}>
        <View style={styles.flex}>
          <AppTextInput
            label={`Sets (${DOSE_LIMITS.sets.min}–${DOSE_LIMITS.sets.max})`}
            value={draft.sets}
            onChangeText={(sets) => set({ sets })}
            keyboardType="number-pad"
            maxLength={1}
            editable={!disabled}
          />
        </View>
        <View style={styles.flex}>
          <AppTextInput
            label={`Reps per set (${DOSE_LIMITS.repetitions.min}–${DOSE_LIMITS.repetitions.max})`}
            value={draft.repetitions}
            onChangeText={(repetitions) => set({ repetitions })}
            keyboardType="number-pad"
            maxLength={2}
            editable={!disabled}
          />
        </View>
      </View>
      <InfoNote message={MULTIPLES_OF_FIVE_HINT} />
      <AppTextInput
        label={`Rest between sets, seconds (${DOSE_LIMITS.restSeconds.min}–${DOSE_LIMITS.restSeconds.max})`}
        value={draft.rest}
        onChangeText={(rest) => set({ rest })}
        keyboardType="number-pad"
        maxLength={3}
        editable={!disabled}
      />
      <AppTextInput
        label="Instructions for the patients (optional)"
        value={draft.instructions}
        onChangeText={(instructions) => set({ instructions })}
        multiline
        textAlignVertical="top"
        maxLength={DOSE_LIMITS.maxInstructions}
        editable={!disabled}
        style={styles.textArea}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  actions: { flexDirection: 'row', gap: spacing.lg },
  action: { color: colors.primary, fontWeight: '600' },
  actionDisabled: { color: colors.textSubtle },
  textArea: { minHeight: 90, paddingTop: spacing.md },
});
