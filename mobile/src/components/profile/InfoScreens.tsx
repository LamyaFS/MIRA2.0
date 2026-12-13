// Static, informational Profile screens shared by both roles: Help & Support,
// About MIRA, Privacy & Security. Content describes only what the app actually
// does. No contact details are shown (none exist in the project yet), and no
// medical or legal/compliance claims are made.

import { StyleSheet, Text, View } from 'react-native';

import { MiraBrand } from '@/components/branding/MiraBrand';
import { ScreenContainer } from '@/components/ScreenContainer';
import { Card } from '@/components/ui/Card';
import { IconCircle, type IconName } from '@/components/ui/IconCircle';
import { InfoNote } from '@/components/ui/InfoNote';
import { APP_VERSION } from '@/constants/app';
import { BRAND_NAME, BRAND_TAGLINE } from '@/constants/branding';
import { colors, spacing, typography } from '@/theme';

type Role = 'patient' | 'therapist';

interface Topic {
  title: string;
  body: string;
}

interface Block {
  heading: string;
  icon: IconName;
  topics: Topic[];
}

function InfoBlock({ heading, icon, topics }: Block) {
  return (
    <Card>
      <View style={styles.blockHeader}>
        <IconCircle name={icon} size={36} />
        <Text style={typography.subheading} accessibilityRole="header">
          {heading}
        </Text>
      </View>
      {topics.map((topic) => (
        <View key={topic.title} style={styles.topic}>
          <Text style={typography.label}>{topic.title}</Text>
          <Text style={[typography.caption, styles.body]}>{topic.body}</Text>
        </View>
      ))}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Help & Support
// ---------------------------------------------------------------------------

const HELP_COMMON: Block[] = [
  {
    heading: 'Getting Started',
    icon: 'rocket-outline',
    topics: [
      {
        title: 'How MIRA sessions work',
        body: 'A session is prepared from the patient\'s current exercise plan. The patient connects the session to the MIRA screen with a short code shown on their phone, and the exercises are then done with MIRA.',
      },
      {
        title: 'How exercise plans work',
        body: 'Therapists assign each exercise with sets, repetitions per set, rest between sets and instructions; changes apply from the next session. Patients see their active plan under Exercises; changes made by the therapist appear after a refresh.',
      },
    ],
  },
];

const HELP_PATIENT: Block[] = [
  {
    heading: 'Your Sessions',
    icon: 'fitness-outline',
    topics: [
      {
        title: 'Starting a session',
        body: 'Open Exercises and choose Start Session. While the session is waiting, tap Connect to MIRA and enter the 6-digit code on the MIRA screen. Each code works once and expires after about 5 minutes.',
      },
      {
        title: 'Cancelling a session',
        body: 'A session that has not connected to MIRA yet can be cancelled from the session screen.',
      },
      {
        title: 'Questions about your plan',
        body: 'Your therapist manages your exercises and condition details. Please contact your care team with any questions about your rehabilitation.',
      },
    ],
  },
];

const HELP_THERAPIST: Block[] = [
  {
    heading: 'For Therapists',
    icon: 'medkit-outline',
    topics: [
      {
        title: 'Creating a patient',
        body: 'From Patients, choose Add Patient. MIRA creates the account and patient code, generates a temporary password, and emails a verification link. The patient sets their own password at first sign-in.',
      },
      {
        title: 'Assigning exercises',
        body: 'Open a patient and choose Assign Exercise. Editing a prescription keeps the previous version in the patient\'s prescription history.',
      },
      {
        title: 'Viewing sessions',
        body: 'The Sessions tab lists sessions of your active patients. Open a session to see its exercises, scores and automated feedback.',
      },
      {
        title: 'Therapist notes',
        body: 'Notes are private clinician notes for therapists currently assigned to the patient. Patients never see them.',
      },
      {
        title: 'Removing a patient',
        body: 'Remove Patient ends your care relationship and deactivates your prescriptions. The patient\'s account and history are kept.',
      },
    ],
  },
];

const HELP_ACCOUNT: Block = {
  heading: 'Account',
  icon: 'person-circle-outline',
  topics: [
    {
      title: 'Changing your password',
      body: 'Go to Profile → Change Password. If you are asked to sign in again first, sign out and back in, then try again.',
    },
    {
      title: 'Updating your information',
      body: 'Go to Profile → My Information to update your name.',
    },
    {
      title: 'Trouble signing in',
      body: 'MIRA accounts are created by the care team. If you cannot sign in, contact your care team or MIRA administrator.',
    },
  ],
};

export function HelpScreen({ role }: { role: Role }) {
  const blocks = [...HELP_COMMON, ...(role === 'therapist' ? HELP_THERAPIST : HELP_PATIENT), HELP_ACCOUNT];
  return (
    <ScreenContainer edges={['bottom']}>
      {blocks.map((block) => (
        <InfoBlock key={block.heading} {...block} />
      ))}
    </ScreenContainer>
  );
}

// ---------------------------------------------------------------------------
// About MIRA
// ---------------------------------------------------------------------------

export function AboutScreen() {
  return (
    <ScreenContainer edges={['bottom']}>
      <Card style={styles.about}>
        <MiraBrand variant="compact" />
        <Text style={[typography.caption, styles.center]}>{BRAND_TAGLINE}</Text>
        <Text style={[typography.body, styles.center]}>
          {BRAND_NAME} is a physiotherapy monitoring system designed to support rehabilitation exercise monitoring and
          assessment.
        </Text>
        {APP_VERSION ? <Text style={[typography.small, styles.center]}>Version {APP_VERSION}</Text> : null}
      </Card>
      <InfoNote message="MIRA supports rehabilitation exercise monitoring. It does not diagnose conditions and does not replace your healthcare professional." />
    </ScreenContainer>
  );
}

// ---------------------------------------------------------------------------
// Privacy & Security
// ---------------------------------------------------------------------------

const PRIVACY: Block[] = [
  {
    heading: 'Access',
    icon: 'lock-closed-outline',
    topics: [
      {
        title: 'Signed-in access',
        body: 'MIRA information is available only after signing in with your own account. Accounts are created by the care team; there is no public sign-up.',
      },
      {
        title: 'Role-based access',
        body: 'Patients and therapists have different access. Patients see their own plan and sessions; therapists see only the patients currently assigned to them.',
      },
      {
        title: 'Authorized relationships',
        body: 'Rehabilitation information is shared according to the care relationship. When a therapist is no longer assigned to a patient, that therapist no longer sees the patient\'s information in the app.',
      },
    ],
  },
  {
    heading: 'On This Device',
    icon: 'phone-portrait-outline',
    topics: [
      {
        title: 'Your sign-in',
        body: 'The app keeps your sign-in in the device\'s secure storage and never stores your password. Signing out removes it.',
      },
    ],
  },
  {
    heading: 'Automated Feedback',
    icon: 'sparkles-outline',
    topics: [
      {
        title: 'AI-generated exercise feedback',
        body: 'Feedback generated by MIRA is supportive information about how exercises were performed. It is not a medical diagnosis and not a statement by your therapist.',
      },
    ],
  },
];

export function PrivacyScreen() {
  return (
    <ScreenContainer edges={['bottom']}>
      {PRIVACY.map((block) => (
        <InfoBlock key={block.heading} {...block} />
      ))}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  blockHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  topic: { gap: 2, paddingTop: spacing.xs },
  body: { color: colors.textMuted },
  about: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
  center: { textAlign: 'center' },
});
