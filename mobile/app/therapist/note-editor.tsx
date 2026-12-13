// Create a new therapist note, or edit the text of the therapist's own note.
// therapist_id always comes from the signed-in therapist (never user input).
// No delete. RLS and triggers enforce the active relationship and authorship.

import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { AppTextInput } from '@/components/AppTextInput';
import { EmptyState } from '@/components/EmptyState';
import { errorTextStyle } from '@/components/ErrorState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { InfoNote } from '@/components/ui/InfoNote';
import { ResourceState } from '@/components/ui/ResourceState';
import { useMyTherapistId, useTherapistNote } from '@/hooks/therapist';
import { ERROR_MESSAGES, toAppError } from '@/lib/errors';
import { createNote, NOTE_MAX_LENGTH, updateNote, validateNote } from '@/services/therapist';
import { spacing, typography } from '@/theme';

const SAVE_FAILED = 'The note could not be saved. You may no longer be assigned to this patient.';

export default function NoteEditorScreen() {
  const { patientId, noteId } = useLocalSearchParams<{ patientId: string; noteId?: string }>();
  const isEdit = Boolean(noteId);
  const therapistId = useMyTherapistId();
  const existing = useTherapistNote(noteId);

  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (existing.data) setText((current) => current || existing.data?.note || '');
  }, [existing.data]);

  async function handleSave() {
    if (inFlight.current || !patientId || !therapistId.data) return;
    const validation = validateNote(text);
    if (validation) {
      setError(validation);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      if (isEdit && noteId) await updateNote(noteId, text);
      else await createNote({ patientId, myTherapistId: therapistId.data, note: text });
      router.back();
    } catch (err) {
      const kind = toAppError(err).kind;
      setError(kind === 'unknown' ? SAVE_FAILED : ERROR_MESSAGES[kind].message);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  // Editing: the note must exist and belong to the current therapist.
  const editBlocked = isEdit && existing.data !== undefined && (!existing.data || !existing.data.isMine);

  return (
    <ScreenContainer edges={['bottom']}>
      <ResourceState {...therapistId} onRetry={therapistId.reload}>
        {() =>
          editBlocked ? (
            <EmptyState title="Note not editable" message="You can only edit your own notes." />
          ) : (
            <View style={styles.sections}>
              <Text style={typography.heading}>{isEdit ? 'Edit note' : 'New note'}</Text>
              <InfoNote message="Private clinician note. Patients never see therapist notes." />
              <AppTextInput
                label="Note"
                value={text}
                onChangeText={setText}
                multiline
                textAlignVertical="top"
                maxLength={NOTE_MAX_LENGTH}
                editable={!saving}
                style={styles.textArea}
              />
              <Text style={typography.small}>
                {text.trim().length} / {NOTE_MAX_LENGTH}
              </Text>
              {error ? <Text style={errorTextStyle}>{error}</Text> : null}
              <PrimaryButton label={isEdit ? 'Save changes' : 'Save note'} onPress={handleSave} loading={saving} />
            </View>
          )
        }
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sections: { gap: spacing.md },
  textArea: { minHeight: 180, paddingTop: spacing.md },
});
