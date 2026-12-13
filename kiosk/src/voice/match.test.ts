import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMAND_PHRASES, exactCommand, matchCommand, phraseScore, similarity, tokens, wordMatch, type VoiceCommandId } from './match.ts';

const PREPARE: VoiceCommandId[] = ['ready', 'back-to-plan', 'skip-exercise', 'play-audio', 'play-video', 'pause-video', 'replay-video'];
const EXECUTE: VoiceCommandId[] = ['add-one', 'remove-one', 'complete-set', 'skip-exercise', 'end-session'];
const PLAN: VoiceCommandId[] = ['continue-session', 'end-session'];
const CONFIRM: VoiceCommandId[] = ['yes', 'no'];

test('tokens drop filler words and punctuation', () => {
  assert.deepEqual(tokens('Um, MIRA please — I’m READY!'), ["i'm", 'ready']);
  assert.deepEqual(tokens('...'), []);
});

test('similarity tolerates small recognition errors', () => {
  assert.equal(similarity("i'm", 'im'), 1);
  assert.ok(similarity('session', 'sessions') > 0.8);
  assert.ok(similarity('end', 'and') < 0.75);
  assert.equal(wordMatch('done', "don't"), 0, 'short words must match exactly');
  assert.equal(wordMatch('finish', 'finished'), 0);
  assert.ok(wordMatch('session', 'sessions') > 0.8);
});

test('the button labels themselves are understood', () => {
  assert.equal(matchCommand('I’m Ready — Start Exercise', PREPARE), 'ready');
  assert.equal(matchCommand('Start Session', PLAN), 'continue-session');
  assert.equal(matchCommand('End Session', PLAN), 'end-session');
  assert.equal(matchCommand('Skip Exercise', EXECUTE), 'skip-exercise');
  assert.equal(matchCommand('Play Video', PREPARE), 'play-video');
  assert.equal(matchCommand('Next Exercise', ['next']), 'next');
});

test('loose wording and small mistakes still match', () => {
  assert.equal(matchCommand('okay i am ready now', PREPARE), 'ready');
  assert.equal(matchCommand('im ready', PREPARE), 'ready');
  assert.equal(matchCommand('lets start the exercise', PREPARE), 'ready');
  assert.equal(matchCommand('end sessions', PLAN), 'end-session');
  assert.equal(matchCommand('add one more', EXECUTE), 'add-one');
  assert.equal(matchCommand('the set is done', EXECUTE), 'complete-set');
  assert.equal(matchCommand('read me the instructions', PREPARE), 'play-audio');
  assert.equal(matchCommand('yeah sure', CONFIRM), 'yes');
  assert.equal(matchCommand('no thanks', CONFIRM), 'no');
});

test('only commands on the current screen can match', () => {
  assert.equal(matchCommand('end the session', PREPARE), null);
  assert.equal(matchCommand('yes', EXECUTE), null);
  assert.equal(matchCommand("i'm done", ['complete-exercise', 'end-session']), 'complete-exercise');
  assert.equal(matchCommand('done', ['complete-exercise', 'end-session']), null, '"done" alone is too generic');
});

test('what the Jetson microphone really produced does not trigger the wrong thing', () => {
  const COUNTDOWN: VoiceCommandId[] = ['cancel-countdown'];
  assert.equal(matchCommand("i'm ready", COUNTDOWN), null, '"ready" never cancels the countdown');
  assert.equal(matchCommand('done', CONFIRM), null, "done is not don't");
  assert.equal(matchCommand('show finish', EXECUTE), null);
  assert.equal(matchCommand('add a the', EXECUTE), null);
  assert.equal(matchCommand('i go', PREPARE), null);
  assert.equal(matchCommand('cancel start the session please', PLAN), 'continue-session', '"can you" heard as "cancel"');
  assert.equal(matchCommand('cancel start the session please', EXECUTE), null, 'never ends the session');
  assert.equal(matchCommand('can you start the session please', PLAN), 'continue-session');
  for (const text of ['how', 'this is', 'the', 'no listen']) {
    assert.equal(matchCommand(text, [...PREPARE, ...EXECUTE, ...PLAN]), null, text);
  }
});

test('unrelated speech does not trigger anything', () => {
  for (const text of ['what time is it', 'my shoulder hurts a bit', 'hello there', '', 'the']) {
    assert.equal(matchCommand(text, [...PREPARE, ...EXECUTE]), null, text);
  }
});

test('a phrase shared by two active commands runs neither', () => {
  assert.equal(matchCommand('continue', ['resume', 'next']), null);
  assert.equal(exactCommand('continue', ['resume', 'next']), null);
  assert.equal(exactCommand('continue', ['next']), 'next');
});

test('"skip" during the rest never skips the exercise without asking', () => {
  const REST: VoiceCommandId[] = ['skip-rest', 'skip-exercise', 'end-session'];
  assert.equal(matchCommand('skip rest', REST), 'skip-rest');
  assert.equal(matchCommand('skip', REST), 'skip-exercise'); // asks for confirmation first
});

test('counting needs an explicit phrase: "done" or "five" never adds repetitions', () => {
  for (const text of ['done', 'five', 'next', 'completed', "i'm done", 'i finished five']) {
    assert.notEqual(matchCommand(text, EXECUTE), 'add-one', text);
    assert.notEqual(exactCommand(text, EXECUTE), 'add-one', text);
  }
  assert.equal(Object.hasOwn(COMMAND_PHRASES, 'done-five'), false);
});

// Commands registered on the same screen at the same time (components/*.tsx).
const SCREENS: Record<string, VoiceCommandId[]> = {
  idle: ['start'],
  plan: ['continue-session', 'finish-session', 'end-session'],
  prepare: ['ready', 'back-to-plan', 'skip-exercise', 'play-audio', 'stop-audio', 'play-video', 'pause-video', 'replay-video'],
  countdown: ['cancel-countdown'],
  live: ['add-one', 'remove-one', 'complete-set', 'complete-exercise', 'skip-exercise', 'end-session'],
  rest: ['skip-rest', 'skip-exercise', 'end-session'],
  result: ['next'],
  summary: ['finish'],
  confirm: ['yes', 'no'],
};

test('no phrase belongs to two commands on the same screen', () => {
  for (const [screen, ids] of Object.entries(SCREENS)) {
    const owner = new Map<string, VoiceCommandId>();
    for (const id of ids) {
      for (const phrase of COMMAND_PHRASES[id]) {
        const key = tokens(phrase).join(' ');
        assert.ok(!owner.has(key) || owner.get(key) === id, `${screen}: "${phrase}" is both ${owner.get(key)} and ${id}`);
        owner.set(key, id);
      }
    }
  }
});

test('phrase scores stay within 0-1 and exact phrases score 1', () => {
  assert.equal(phraseScore(['next'], ['next']), 1);
  assert.ok(phraseScore(['next', 'one'], ['next']) < 1);
  assert.equal(phraseScore([], ['next']), 0);
});

test('every command has phrases', () => {
  for (const [id, list] of Object.entries(COMMAND_PHRASES)) assert.ok(list.length > 0, id);
});

test('an exact phrase picks its command at once, anything else is left to MIRA', () => {
  assert.equal(exactCommand('Start.', ['start', 'skip-exercise']), 'start');
  assert.equal(exactCommand('Cancel!', ['cancel-countdown']), 'cancel-countdown');
  assert.equal(exactCommand('cancel', CONFIRM), 'no');
  assert.equal(exactCommand('could you start please', ['start']), null);
  assert.equal(exactCommand('stat', ['start']), null);
  assert.equal(exactCommand('', ['start']), null);
});
