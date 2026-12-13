// Private therapist note (never shown in the patient app). Other therapists'
// names are not readable under RLS, so authors are "You" or "Another therapist".

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '@/components/ui/Card';
import { formatDateTime } from '@/lib/format';
import { colors, spacing, typography } from '@/theme';
import type { TherapistNote } from '@/types/therapist';

interface Props {
  note: TherapistNote;
  onEdit?: () => void; // only offered for the current therapist's own notes
}

export function NoteCard({ note, onEdit }: Props) {
  const edited = note.updatedAt !== note.createdAt;

  return (
    <Card>
      <View style={styles.header}>
        <Text style={typography.label}>{note.isMine ? 'You' : 'Another therapist'}</Text>
        <Text style={typography.small}>
          {formatDateTime(note.createdAt)}
          {edited ? ' · edited' : ''}
        </Text>
      </View>
      <Text style={typography.body}>{note.note}</Text>
      {note.isMine && onEdit ? (
        <Pressable accessibilityRole="button" onPress={onEdit} hitSlop={12} style={styles.edit}>
          <Text style={styles.editLabel}>Edit</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  edit: { alignSelf: 'flex-end', minHeight: 32, justifyContent: 'center' },
  editLabel: { color: colors.primary, fontWeight: '600' },
});
