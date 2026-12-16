// Own-profile operations shared by the patient and therapist apps.
// Reads/updates only the caller's own profiles row (RLS + column grants:
// only full_name and avatar_url are client-updatable).

import { asRecord, optString, reqString } from '@/lib/parse';
import { supabase } from '@/lib/supabase';

import { run } from './shared';
import { fetchActivePatients } from './therapist';

export interface BasicProfile {
  fullName: string;
  avatarUrl: string | null;
}

export function fetchMyBasicProfile(userId: string): Promise<BasicProfile> {
  return run(async () => {
    const { data, error } = await supabase
      .from('profiles')
      .select('full_name, avatar_url')
      .eq('id', userId)
      .single();
    if (error) throw error;
    const record = asRecord(data);
    return { fullName: reqString(record, 'full_name'), avatarUrl: optString(record, 'avatar_url') };
  });
}

export function updateMyFullName(userId: string, fullName: string): Promise<void> {
  return run(async () => {
    const { error } = await supabase.from('profiles').update({ full_name: fullName }).eq('id', userId);
    if (error) throw error;
  });
}

// ---------------------------------------------------------------------------
// Profile statistics (exact counts; RLS decides which rows are visible:
// a patient counts their own rows, a therapist those of actively linked
// patients). Counts only — no row data is fetched.
// ---------------------------------------------------------------------------

export interface ProfileStat {
  label: string;
  value: number;
}

async function exactCount(query: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

function countCompletedSessions(): Promise<number> {
  return exactCount(
    supabase
      .from('rehab_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'completed')
      .is('test_mode', null), // tests (replay / experimental) are not sessions completed
  );
}

export function fetchTherapistProfileStats(): Promise<ProfileStat[]> {
  return run(async () => {
    const [patients, completed] = await Promise.all([
      fetchActivePatients().then((list) => list.length),
      countCompletedSessions(),
    ]);
    return [
      { label: 'Active Patients', value: patients },
      { label: 'Completed Sessions', value: completed },
    ];
  });
}

export function fetchPatientProfileStats(): Promise<ProfileStat[]> {
  return run(async () => {
    const [exercises, completed] = await Promise.all([
      exactCount(supabase.from('assignments').select('id', { count: 'exact', head: true }).eq('is_active', true)),
      countCompletedSessions(),
    ]);
    return [
      { label: 'Active Exercises', value: exercises },
      { label: 'Completed Sessions', value: completed },
    ];
  });
}
