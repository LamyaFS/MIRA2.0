// Demonstration media for one exercise: the bundled video (native <video>,
// large touch controls) with the illustration as poster, or the illustration
// alone when no video exists or none of its formats can play. Playback is
// always started by the user and never starts the exercise when it ends.

import { useRef, useState } from 'react';

import { exerciseDemoMedia } from '../lib/exerciseMedia';
import { useVoiceCommands } from '../voice/registry';
import { Icon } from './Icon';

interface Props {
  code: string;
  name: string;
}

type PlayState = 'idle' | 'playing' | 'paused' | 'ended';

export function ExerciseVideo({ code, name }: Props) {
  const media = exerciseDemoMedia(code);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<PlayState>('idle');
  const [failedSources, setFailedSources] = useState(0);
  const [imageFailed, setImageFailed] = useState(false);

  const videoUnavailable = media.kind === 'video' && failedSources >= media.video.sources.length;
  const fallbackImage = media.kind === 'video' ? media.poster : media.kind === 'image' ? media.src : null;
  const hasVideo = media.kind === 'video' && !videoUnavailable;
  const startVideo = (fromStart: boolean) => {
    const video = videoRef.current;
    if (!video) return;
    if (fromStart || video.ended) video.currentTime = 0;
    void video.play().catch(() => setState('paused'));
  };
  useVoiceCommands([
    { id: 'play-video', run: () => startVideo(false), enabled: hasVideo && state !== 'playing' },
    { id: 'pause-video', run: () => videoRef.current?.pause(), enabled: hasVideo && state === 'playing' },
    { id: 'replay-video', run: () => startVideo(true), enabled: hasVideo && state !== 'idle' },
  ]);

  if (media.kind !== 'video' || videoUnavailable) {
    return (
      <figure className="demo">
        <div className="demo-frame demo-frame-image">
          {fallbackImage && !imageFailed ? (
            <img src={fallbackImage} alt={`${name} illustration`} onError={() => setImageFailed(true)} />
          ) : (
            <div className="image-fallback demo-fallback" aria-hidden>
              ●
            </div>
          )}
        </div>
        <figcaption className="demo-caption">Follow the picture and the steps for this exercise.</figcaption>
      </figure>
    );
  }

  const play = () => {
    const video = videoRef.current;
    if (!video) return;
    if (state === 'ended') video.currentTime = 0;
    void video.play().catch(() => setState('paused'));
  };
  const pause = () => videoRef.current?.pause();
  const replay = () => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    void video.play().catch(() => setState('paused'));
  };

  return (
    <figure className="demo">
      <div className="demo-frame">
        <video
          ref={videoRef}
          className="demo-video"
          poster={media.poster ?? undefined}
          preload="metadata"
          playsInline
          aria-label={`Demonstration video: ${name}`}
          onPlay={() => setState('playing')}
          onPause={(event) => setState(event.currentTarget.ended ? 'ended' : 'paused')}
          onEnded={() => setState('ended')}
          onClick={() => (state === 'playing' ? pause() : play())}
        >
          {media.video.sources.map((source) => (
            <source
              key={source.type}
              src={source.src}
              type={source.type}
              onError={() => setFailedSources((count) => count + 1)}
            />
          ))}
          {media.video.captions ? (
            <track kind="captions" src={media.video.captions} srcLang="en" label="English" default />
          ) : null}
        </video>
        {state !== 'playing' ? (
          <button className="demo-overlay" onClick={play} aria-label={state === 'ended' ? 'Watch again' : 'Play demonstration'}>
            <span className="demo-overlay-icon">
              <Icon name={state === 'ended' ? 'replay' : 'play'} />
            </span>
          </button>
        ) : null}
      </div>
      <div className="demo-controls" role="group" aria-label="Video controls">
        {state === 'playing' ? (
          <button className="btn btn-outline demo-btn" onClick={pause}>
            <Icon name="pause" /> Pause Video
          </button>
        ) : (
          <button className="btn btn-outline demo-btn" onClick={play}>
            <Icon name="play" /> {state === 'ended' ? 'Watch Again' : state === 'paused' ? 'Continue Video' : 'Play Video'}
          </button>
        )}
        <button className="btn btn-outline demo-btn" onClick={replay} disabled={state === 'idle'}>
          <Icon name="replay" /> Replay Video
        </button>
        <span className="visually-hidden" aria-live="polite">
          {state === 'ended' ? 'Demonstration finished' : ''}
        </span>
      </div>
    </figure>
  );
}
