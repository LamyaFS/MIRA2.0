// The MIRA 2.0 dashboard's backend surface: Edge Functions (robot-lobby,
// face-enrollment, navigation-request, kiosk-session set attempts) and the
// local pose service. Screens use this interface only, so the development
// mock (mock.ts, VITE_MIRA2_MOCK) can stand in for both without hardware.

import type { GroupMemberSession, LobbyQr, LobbyState } from '../group/lobby.ts';
import type { EnrolledParticipant, Embedding, CaptureQuality } from '../identity/participants.ts';
import type { NavigationRequest } from '../navigation/navigation.ts';
import type { BoutResult } from '../monitoring/boutAnalysis.ts';
import type { BoutSaveOutcome } from '../monitoring/boutSave.ts';
import type { SessionUpdateRequest, SessionUpdateResponse } from '../types';
import type { PoseClient } from './poseClient.ts';

export type ApiResult<T> = { ok: true; value: T } | { ok: false; message: string; code: string | null };
export type ApiDone = { ok: true } | { ok: false; message: string; code: string | null };

export interface Mira2Api {
  readonly mock: boolean;
  readonly pose: PoseClient;
  readonly poseUrl: string;

  openLobby(): Promise<ApiResult<LobbyQr>>;
  lobbyState(): Promise<ApiResult<LobbyState | null>>;
  startLobby(): Promise<ApiResult<GroupMemberSession[]>>;
  closeLobby(): Promise<ApiDone>;

  enrolledParticipants(): Promise<ApiResult<EnrolledParticipant[]>>;
  storeEnrollment(input: { patientId: string; embedding: Embedding; quality: CaptureQuality; modelVersion: string }): Promise<ApiDone>;

  startSetAttempt(body: Record<string, unknown>): Promise<ApiResult<{ attemptId: string; attemptNumber: number }>>;
  finalizeSetAttempt(body: Record<string, unknown>): Promise<ApiDone>;
  updateSession(request: SessionUpdateRequest): Promise<SessionUpdateResponse>;
  recordBoutScore(
    sessionId: string,
    sequenceNumber: number,
    setNumber: number,
    boutNumber: number,
    result: BoutResult,
    setAttemptId?: string,
  ): Promise<BoutSaveOutcome>;

  pendingNavigation(): Promise<ApiResult<NavigationRequest | null>>;
  markArrived(id: string): Promise<ApiDone>;
  completeNavigation(id: string): Promise<ApiDone>;
}
