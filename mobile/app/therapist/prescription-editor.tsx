// Assign a new exercise (create) or edit an existing prescription (replace).
// The therapist sets the dose per exercise: sets (1-5), repetitions per set
// (1-30) and rest between sets (0-180 s), starting from a preset (Standard by
// default) that can then be edited. All writes go through the trusted
// manage-prescription Edge Function. Editing never changes a prescription in
// place: the backend deactivates the old row and creates a new one, preserving
// history; sessions already started keep their own copy.

import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { EmptyState } from '@/components/EmptyState';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { FilterChips } from '@/components/ui/FilterChips';
import { ExerciseThumbnail } from '@/components/ui/ExerciseImage';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { useActiveExercises, useTherapistAssignment } from '@/hooks/therapist';
import { MULTIPLES_OF_FIVE_HINT } from '@/lib/boutScores';
import { DEFAULT_DOSE, DOSE_LIMITS, DOSE_PRESETS, type DosePresetKey, presetFor } from '@/lib/dose';
import { createPrescription, replacePrescription, validatePrescription } from '@/services/therapistActions';
import { colors, spacing, typography } from '@/theme';
import type { PrescriptionValues } from '@/types/actions';

const PRESET_OPTIONS = (Object.keys(DOSE_PRESETS) as DosePresetKey[]).map((key) => ({
  value: key,
  label: DOSE_PRESETS[key].label,
}));

function toInt(text: string): number {
  return /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
}

export default function PrescriptionEditorScreen() {
  const { patientId, assignmentId } = useLocalSearchParams<{ patientId: string; assignmentId?: string }>();
  const isReplace = Boolean(assignmentId);
  const exercises = useActiveExercises();
  const existing = useTherapistAssignment(assignmentId);

  const [exerciseId, setExerciseId] = useState<string | null>(null);
  // New prescriptions start from the Standard preset.
  const [sets, setSets] = useState(String(DEFAULT_DOSE.sets));
  const [repetitions, setRepetitions] = useState(String(DEFAULT_DOSE.repetitions));
  const [rest, setRest] = useState(String(DEFAULT_DOSE.restSeconds));
  const [instructions, setInstructions] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const prefilled = useRef(false);

  // Replace mode: pre-fill from the current prescription (once).
  useEffect(() => {
    const current = existing.data;
    if (!current || prefilled.current) return;
    prefilled.current = true;
    setSets(String(current.sets));
    setRepetitions(String(current.repetitions));
    setRest(String(current.restSeconds));
    setInstructions(current.therapistInstructions ?? '');
  }, [existing.data]);

  function applyPreset(key: DosePresetKey) {
    const { dose } = DOSE_PRESETS[key];
    setSets(String(dose.sets));
    setRepetitions(String(dose.repetitions));
    setRest(String(dose.restSeconds));
  }
  const selectedPreset = presetFor({ sets: toInt(sets), repetitions: toInt(repetitions), restSeconds: toInt(rest) });

  async function handleSave() {
    if (inFlight.current || !patientId) return;
    const values: PrescriptionValues = {
      sets: toInt(sets),
      repetitions: toInt(repetitions),
      restSeconds: toInt(rest),
      instructions: instructions.trim() ? instructions : null,
    };
    if (!isReplace && !exerciseId) return setError('Please choose an exercise.');
    const validation = validatePrescription(values);
    if (validation) return setError(validation);

    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const result =
        isReplace && assignmentId
          ? await replacePrescription(assignmentId, values)
          : await createPrescription({ patientId, exerciseId: exerciseId ?? '', ...values });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.back();
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const form = (
    <>
      <Text style={typography.label}>Start from a preset, then adjust</Text>
      <FilterChips
        options={PRESET_OPTIONS}
        value={selectedPreset ?? ('' as DosePresetKey)}
        onChange={applyPreset}
      />
      <Text style={typography.caption}>
        {selectedPreset ? `${DOSE_PRESETS[selectedPreset].label}: ${DOSE_PRESETS[selectedPreset].hint}` : 'Custom values'}
      </Text>
      <View style={styles.row}>
        <View style={styles.flex}>
          <AppTextInput
            label={`Sets (${DOSE_LIMITS.sets.min}–${DOSE_LIMITS.sets.max})`}
            value={sets}
            onChangeText={setSets}
            keyboardType="number-pad"
            maxLength={1}
            editable={!saving}
          />
        </View>
        <View style={styles.flex}>
          <AppTextInput
            label={`Reps per set (${DOSE_LIMITS.repetitions.min}–${DOSE_LIMITS.repetitions.max})`}
            value={repetitions}
            onChangeText={setRepetitions}
            keyboardType="number-pad"
            maxLength={2}
            editable={!saving}
          />
        </View>
      </View>
      <InfoNote message={MULTIPLES_OF_FIVE_HINT} />
      <AppTextInput
        label={`Rest between sets, seconds (${DOSE_LIMITS.restSeconds.min}–${DOSE_LIMITS.restSeconds.max})`}
        value={rest}
        onChangeText={setRest}
        keyboardType="number-pad"
        maxLength={3}
        editable={!saving}
      />
      <InfoNote message="Changes apply from the patient's next session. Defaults are general starting points; adjust them to the patient." />
      <AppTextInput
        label="Instructions for the patient (optional)"
        value={instructions}
        onChangeText={setInstructions}
        multiline
        textAlignVertical="top"
        maxLength={DOSE_LIMITS.maxInstructions}
        editable={!saving}
        style={styles.textArea}
      />
      {error ? <Text style={errorTextStyle}>{error}</Text> : null}
      <PrimaryButton label={isReplace ? 'Save changes' : 'Assign Exercise'} onPress={handleSave} loading={saving} />
    </>
  );

  if (isReplace) {
    return (
      <ScreenContainer edges={['bottom']}>
        <ResourceState {...existing} onRetry={existing.reload}>
          {(current) =>
            !current || !current.isActive || !current.prescribedByMe ? (
              <EmptyState title="Cannot edit" message="You can only edit your own active prescriptions." />
            ) : (
              <View style={styles.sections}>
                <Card tone="soft">
                  <View style={styles.row}>
                    <ExerciseThumbnail code={current.exercise?.code} name={current.exercise?.name} size={64} />
                    <Text style={[typography.heading, styles.flex]}>{current.exercise?.name ?? 'Exercise'}</Text>
                  </View>
                </Card>
                <InfoNote message="Saving keeps the current prescription as history and creates a new one with these values." />
                {form}
              </View>
            )
          }
        </ResourceState>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer edges={['bottom']}>
      <SectionHeader title="Choose an exercise" />
      <ResourceState {...exercises} onRetry={exercises.reload}>
        {(list) => (
          <View style={styles.sections}>
            {list.map((option) => {
              const selected = option.id === exerciseId;
              return (
                <Card
                  key={option.id}
                  onPress={() => setExerciseId(option.id)}
                  accessibilityLabel={`${option.name}${selected ? ', selected' : ''}`}
                  style={selected && styles.selected}
                >
                  <View style={styles.row}>
                    <ExerciseThumbnail code={option.code} name={option.name} size={56} />
                    <View style={styles.flex}>
                      <Text style={typography.subheading}>{option.name}</Text>
                      <Text style={typography.caption} numberOfLines={2}>
                        {option.description}
                      </Text>
                    </View>
                  </View>
                </Card>
              );
            })}
          </View>
        )}
      </ResourceState>
      <SectionHeader title="Prescription" />
      {form}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  selected: { borderColor: colors.primary, borderWidth: 2 },
  textArea: { minHeight: 110, paddingTop: spacing.md },
});
