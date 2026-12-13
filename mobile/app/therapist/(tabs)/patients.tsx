// Therapist Patients: actively linked patients from get_my_active_patients().

import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { EmptyState } from '@/components/EmptyState';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenContainer } from '@/components/ScreenContainer';
import { PatientCard } from '@/components/therapist/PatientCard';
import { ResourceState } from '@/components/ui/ResourceState';
import { SearchInput } from '@/components/ui/SearchInput';
import { useTherapistPatients } from '@/hooks/therapist';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { spacing, typography } from '@/theme';

export default function TherapistPatientsScreen() {
  const patients = useTherapistPatients();
  const [query, setQuery] = useState('');

  // Refresh after returning from Add Patient / Remove Patient.
  useRefreshOnFocus(patients.refresh);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!patients.data || !needle) return patients.data;
    return patients.data.filter(
      (patient) =>
        patient.fullName.toLowerCase().includes(needle) || patient.patientCode.toLowerCase().includes(needle),
    );
  }, [patients.data, query]);

  return (
    <ScreenContainer edges={['top']} refreshing={patients.refreshing} onRefresh={patients.refresh}>
      <View style={styles.titleRow}>
        <Text style={[typography.title, styles.flex]} accessibilityRole="header">
          Patients
        </Text>
      </View>
      <PrimaryButton label="Add Patient" onPress={() => router.push('/therapist/add-patient')} />
      <SearchInput value={query} onChangeText={setQuery} placeholder="Search by name or patient code" />

      <ResourceState data={filtered} loading={patients.loading} error={patients.error} onRetry={patients.reload}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState
              title={query.trim() ? 'No matching patients' : 'No patients yet'}
              message={
                query.trim()
                  ? 'Try a different name or patient code.'
                  : 'Patients actively assigned to you will appear here.'
              }
            />
          ) : (
            <View style={styles.list}>
              {list.map((patient) => (
                <PatientCard
                  key={patient.id}
                  patient={patient}
                  onPress={() =>
                    router.push({ pathname: '/therapist/patients/[patientId]', params: { patientId: patient.id } })
                  }
                />
              ))}
            </View>
          )
        }
      </ResourceState>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  flex: { flex: 1 },
  list: { gap: spacing.sm },
});
