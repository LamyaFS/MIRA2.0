// Idle screen of a ready kiosk. "Get Started" opens code entry; nothing is
// sent to the server from here.

import { useAssistantContext, useVoiceCommands } from '../voice/registry';
import { Icon, type IconName } from './Icon';

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  { icon: 'clipboard', title: 'Personalised Exercise Plan', text: 'Your therapist’s prescribed exercises for today.' },
  { icon: 'playSquare', title: 'Guided Instructions and Videos', text: 'Clear demonstrations and easy-to-follow guidance.' },
  { icon: 'shieldHeart', title: 'Safe and Supportive Rehabilitation', text: 'A guided experience designed to support your recovery.' },
];

export function WelcomeView({ onStart }: { onStart: () => void }) {
  useVoiceCommands([{ id: 'start', run: onStart }]);
  useAssistantContext({ screen: 'welcome screen' });
  return (
    <main className="screen welcome">
      <div className="welcome-hero">
        <h1 className="display display-xl">
          Welcome to <span className="accent">MIRA</span>
        </h1>
        <p className="lead">
          Your robotic rehabilitation assistant is ready
          <br />
          to help you with today’s exercises.
        </p>
        <button className="btn btn-primary btn-hero" onClick={onStart}>
          Get Started <Icon name="arrowRight" />
        </button>
      </div>
      <ul className="feature-cards">
        {FEATURES.map((feature) => (
          <li key={feature.title} className="card feature-card">
            <span className="icon-circle icon-circle-lg">
              <Icon name={feature.icon} />
            </span>
            <h2 className="feature-title">{feature.title}</h2>
            <p className="feature-text">{feature.text}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
