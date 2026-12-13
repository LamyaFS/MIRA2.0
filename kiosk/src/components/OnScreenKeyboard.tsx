// Large-key touchscreen QWERTY keyboard (letters, two symbol pages, shift and
// caps lock). Rendering only — the key logic is in network/keyboard.ts.

import { displayChar, LAYOUTS, type KeyAction, type KeyboardState } from '../network/keyboard';
import { Icon } from './Icon';

interface Props {
  state: KeyboardState;
  onKey: (action: KeyAction) => void;
  enterLabel: string;
  enterDisabled: boolean;
  onEnter: () => void;
}

export function OnScreenKeyboard({ state, onKey, enterLabel, enterDisabled, onEnter }: Props) {
  const rows = LAYOUTS[state.mode];
  const shiftLabel = state.shift === 'caps' ? 'Caps lock on' : state.shift === 'once' ? 'Shift on' : 'Shift';
  return (
    <div className="osk" role="group" aria-label="On-screen keyboard">
      {rows.map((row, r) => (
        <div key={`${state.mode}-${r}`} className="osk-row">
          {state.mode === 'letters' && r === rows.length - 1 ? (
            <button
              type="button"
              className={`osk-key osk-wide osk-shift osk-shift-${state.shift}`}
              onClick={() => onKey({ type: 'shift' })}
              aria-label={shiftLabel}
              aria-pressed={state.shift !== 'off'}
            >
              <Icon name="shift" />
            </button>
          ) : null}
          {[...row].map((char, i) => {
            const shown = displayChar(char, state);
            return (
              <button key={`${char}-${i}`} type="button" className="osk-key" onClick={() => onKey({ type: 'char', char })} aria-label={shown === ' ' ? 'Space' : shown}>
                {shown}
              </button>
            );
          })}
          {r === rows.length - 1 ? (
            <button type="button" className="osk-key osk-wide" onClick={() => onKey({ type: 'backspace' })} aria-label="Backspace">
              <Icon name="backspace" />
            </button>
          ) : null}
        </div>
      ))}
      <div className="osk-row">
        <button
          type="button"
          className="osk-key osk-wide osk-mode"
          onClick={() => onKey({ type: 'mode', mode: state.mode === 'letters' ? 'symbols' : 'letters' })}
          aria-label={state.mode === 'letters' ? 'Numbers and symbols' : 'Letters'}
        >
          {state.mode === 'letters' ? '123' : 'ABC'}
        </button>
        {state.mode !== 'letters' ? (
          <button
            type="button"
            className="osk-key osk-wide osk-mode"
            onClick={() => onKey({ type: 'mode', mode: state.mode === 'symbols' ? 'more' : 'symbols' })}
            aria-label={state.mode === 'symbols' ? 'More symbols' : 'Numbers and symbols'}
          >
            {state.mode === 'symbols' ? '#+=' : '123'}
          </button>
        ) : null}
        <button type="button" className="osk-key osk-space" onClick={() => onKey({ type: 'space' })} aria-label="Space">
          space
        </button>
        <button type="button" className="osk-key osk-enter" onClick={onEnter} disabled={enterDisabled}>
          {enterLabel}
        </button>
      </div>
    </div>
  );
}
