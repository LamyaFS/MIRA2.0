// Pure request validation for group-session (unit-tested with Node: see
// validate.test.ts). The database functions re-check everything, including
// the therapist's active relationship with every member.

import { type Accepted, actionOf, allKeys, isInt, isUuid, type Refusal } from "../_shared/fields.ts";

export const ACTION_KEYS = {
  create: ["name", "patient_ids", "scheduled_for", "exercises"],
  list: [],
  get: ["id"],
  cancel: ["id"],
  set_absent: ["id", "patient_id"],
  list_mine: [],
} as const;
export type Action = keyof typeof ACTION_KEYS;
export const ALLOWED_KEYS = allKeys(ACTION_KEYS);

export interface PlanItem {
  exercise_id: string;
  sets: number;
  repetitions: number;
  rest_seconds: number;
  instructions?: string | null;
}

export type GroupRequest =
  | { action: "create"; name: string; patientIds: string[]; scheduledFor: string; exercises: PlanItem[] }
  | { action: "list" | "list_mine" }
  | { action: "get" | "cancel"; id: string }
  | { action: "set_absent"; id: string; patientId: string };

const ITEM_KEYS = ["exercise_id", "sets", "repetitions", "rest_seconds", "instructions"];

function planItem(value: unknown): PlanItem | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "invalid_exercises";
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some((k) => !ITEM_KEYS.includes(k)) || !isUuid(item.exercise_id)) return "invalid_exercises";
  if (!isInt(item.sets, 1, 5)) return "invalid_sets";
  if (!isInt(item.repetitions, 1, 30)) return "invalid_repetitions";
  if (!isInt(item.rest_seconds, 0, 180)) return "invalid_rest";
  const ins = item.instructions;
  if (ins !== undefined && ins !== null && (typeof ins !== "string" || ins.length > 1000)) return "invalid_instructions";
  return {
    exercise_id: item.exercise_id, sets: item.sets, repetitions: item.repetitions, rest_seconds: item.rest_seconds,
    instructions: typeof ins === "string" && ins.trim() !== "" ? ins.trim() : null,
  };
}

export function validateGroupRequest(body: Record<string, unknown>): Accepted<GroupRequest> | Refusal {
  const action = actionOf(body, ACTION_KEYS);
  if (typeof action !== "string") return action;

  if (action === "list" || action === "list_mine") return { ok: true, request: { action } };
  if (action === "get" || action === "cancel") {
    return isUuid(body.id) ? { ok: true, request: { action, id: body.id } } : { ok: false, code: "invalid_request" };
  }
  if (action === "set_absent") {
    return isUuid(body.id) && isUuid(body.patient_id)
      ? { ok: true, request: { action, id: body.id, patientId: body.patient_id } }
      : { ok: false, code: "invalid_request" };
  }

  // create
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name === "" || name.length > 80) return { ok: false, code: "invalid_name" };
  const ids = body.patient_ids;
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 3 || !ids.every(isUuid)
    || new Set(ids.map((x) => (x as string).toLowerCase())).size !== ids.length) {
    return { ok: false, code: "invalid_patients" };
  }
  const date = body.scheduled_for;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    return { ok: false, code: "invalid_date" };
  }
  const list = body.exercises;
  if (!Array.isArray(list) || list.length < 1 || list.length > 10) return { ok: false, code: "invalid_exercises" };
  const exercises: PlanItem[] = [];
  for (const raw of list) {
    const item = planItem(raw);
    if (typeof item === "string") return { ok: false, code: item };
    exercises.push(item);
  }
  if (new Set(exercises.map((x) => x.exercise_id.toLowerCase())).size !== exercises.length) {
    return { ok: false, code: "duplicate_exercise" };
  }
  return { ok: true, request: { action, name, patientIds: ids as string[], scheduledFor: date, exercises } };
}
