// New group session (MIRA 2.0): name, date, 2-3 of the therapist's active
// patients and one shared exercise plan (order, sets, reps, rest, instructions)
// with the prescription editor's dose rules and "multiples of 5" tip. Sent to
// the trusted group-session Edge Function (create); the server re-checks
// everything, including that the patients are the therapist's own.

import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { FilterChips } from '@/components/ui/FilterChips';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { GroupExerciseEditor, newDraft, toInt, type ExerciseDraft } from '@/components/therapist/GroupExerciseEditor';
import { CONDITION_LABELS } from '@/constants/labels';
import { useActiveExercises, useTherapistPatients } from '@/hooks/therapist';
import { addDays, GROUP_LIMITS, localIsoDate, validateGroupForm, type GroupForm } from '@/lib/groupSessions';
import { createGroupSession } from '@/services/groupSessions';
import { validatePrescription } from '@/services/therapistActions';
import { colors, spacing, typography } from '@/theme';

type DateChip = 'today' | 'tomorrow' | '';

export default function NewGroupSessionScreen() {
  const patients = useTherapistPatients();
  const exercises = useActiveExercises();
  const today = localIsoDate(new Date());

  const [name, setName] = useState('');
  const [scheduledFor, setScheduledFor] = useState(today);
  const [patientIds, setPatientIds] = useState<string[]>([]);
  const [plan, setPlan] = useState<ExerciseDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const dateChip: DateChip = scheduledFor === today ? 'today' : scheduledFor === addDays(today, 1) ? 'tomorrow' : '';

  function togglePatient(id: string) {
    setPatientIds((current) => {
      if (current.includes(id)) return current.filter((value) => value !== id);
      if (current.length >= GROUP_LIMITS.maxPatients) return current; // at most 3
      return [...current, id];
    });
  }

  function move(index: number, direction: -1 | 1) {
    setPlan((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target] as ExerciseDraft, next[index] as ExerciseDraft];
      return next;
    });
  }

  async function handleCreate() {
    if (inFlight.current) return;
    const form: GroupForm = {
      name,
      scheduledFor: scheduledFor.trim(),
      patientIds,
      exercises: plan.map((draft) => ({
        exerciseId: draft.exerciseId,
        sets: toInt(draft.sets),
        repetitions: toInt(draft.repetitions),
        restSeconds: toInt(draft.rest),
        instructions: draft.instructions.trim() ? draft.instructions : null,
      })),
    };
    const problem = validateGroupForm(form, today, validatePrescription);
    if (problem) return setError(problem);

    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await createGroupSession(form);
      if (!result.ok) return setError(result.message);
      router.replace({ pathname: '/therapist/groups/[groupId]', params: { groupId: result.data.id } });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <ScreenContainer edges={['bottom']}>
      <AppTextInput label="Group name" value={name} onChangeText={setName} maxLength={GROUP_LIMITS.maxName} editable={!saving} />

      <Text style={typography.label}>Date</Text>
      <FilterChips
        options={[{ value: 'today', label: 'Today' }, { value: 'tomorrow', label: 'Tomorrow' }] as const}
        value={dateChip}
        onChange={(value) => setScheduledFor(value === 'today' ? today : addDays(today, 1))}
      />
      <AppTextInput
        label="Or another date (YYYY-MM-DD)"
        value={scheduledFor}
        onChangeText={setScheduledFor}
        autoCapitalize="none"
        keyboardType="numbers-and-punctuation"
        maxLength={10}
        editable={!saving}
      />

      <SectionHeader title={`Patients (${patientIds.length} of ${GROUP_LIMITS.minPatients}–${GROUP_LIMITS.maxPatients})`} />
      <ResourceState {...patients} onRetry={patients.reload}>
        {(list) =>
          list.length < GROUP_LIMITS.minPatients ? (
            <InfoNote message="A group session needs at least 2 of your active patients." />
          ) : (
            <View style={styles.list}>
              {list.map((patient) => {
                const selected = patientIds.includes(patient.id);
                return (
                  <Card
                    key={patient.id}
                    onPress={() => togglePatient(patient.id)}
                    accessibilityLabel={`${patient.fullName}${selected ? ', selected' : ''}`}
                    style={selected && styles.selected}
                  >
                    <View style={styles.row}>
                      <Avatar name={patient.fullName} size={40} />
                      <View style={styles.flex}>
                        <Text style={typography.subheading}>{patient.fullName}</Text>
                        <Text style={typography.caption}>{CONDITION_LABELS[patient.conditionType]}</Text>
                      </View>
                    </View>
                  </Card>
                );
              })}
            </View>
          )
        }
      </ResourceState>

      <SectionHeader title="Shared exercise plan" />
      <InfoNote message="Every patient in the group does the same exercises in this order. Each gets their own results." />
      {plan.map((draft, index) => (
        <GroupExerciseEditor
          key={draft.exerciseId}
          index={index}
          count={plan.length}
          draft={draft}
          disabled={saving}
          onChange={(next) => setPlan((current) => current.map((item, i) => (i === index ? next : item)))}
          onMove={(direction) => move(index, direction)}
          onRemove={() => setPlan((current) => current.filter((_, i) => i !== index))}
        />
      ))}
      <ResourceState {...exercises} onRetry={exercises.reload}>
        {(options) => {
          const remaining = options.filter((option) => !plan.some((draft) => draft.exerciseId === option.id));
          if (remaining.length === 0 || plan.length >= GROUP_LIMITS.maxExercises) return null;
          return (
            <View style={styles.list}>
              <Text style={typography.label}>Add an exercise</Text>
              <FilterChips
                options={remaining.map((option) => ({ value: option.id, label: option.name }))}
                value=""
                onChange={(id) => {
                  const option = remaining.find((item) => item.id === id);
                  if (option) setPlan((current) => [...current, newDraft(option)]);
                }}
              />
            </View>
          );
        }}
      </ResourceState>

      {error ? <Text style={errorTextStyle}>{error}</Text> : null}
      <PrimaryButton label="Create group session" onPress={handleCreate} loading={saving} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  selected: { borderColor: colors.primary, borderWidth: 2 },
});
