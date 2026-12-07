import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { GalleryMedia } from '../lib/gallery-media';
import styles from './CapturePreview.module.scss';
import { css } from './react-utils';

const subscribeMotion = (listener: () => void): (() => void) => {
  const query = window.matchMedia('(prefers-reduced-motion: reduce)');
  query.addEventListener('change', listener);

  return () => query.removeEventListener('change', listener);
};

const readMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const subscribeVisibility = (listener: () => void): (() => void) => {
  document.addEventListener('visibilitychange', listener);

  return () => document.removeEventListener('visibilitychange', listener);
};

const readVisibility = (): boolean => !document.hidden;
const serverReducedMotion = (): boolean => true;
const serverVisible = (): boolean => false;

export interface CapturePreviewProps {
  title: string;
  media: GalleryMedia | null;
  baseUrl: string;
  active: boolean;
}

export const CapturePreview = ({ title, media, baseUrl, active }: CapturePreviewProps): JSX.Element => {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [failedVideo, setFailedVideo] = useState<string | null>(null);
  const [inView, setInView] = useState(false);
  const reducedMotion = useSyncExternalStore(subscribeMotion, readMotion, serverReducedMotion);
  const visible = useSyncExternalStore(subscribeVisibility, readVisibility, serverVisible);
  const captureRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const posterAvailable = media !== null && failedImage !== media.poster;
  const videoPath = posterAvailable ? media.video : undefined;
  const showVideo = active && inView && visible && !reducedMotion && videoPath !== undefined && failedVideo !== videoPath;

  useEffect(() => {
    const capture = captureRef.current;

    if (!active || !capture) {
      return;
    }

    const observer = new IntersectionObserver(entries => setInView(entries[0]?.isIntersecting ?? false));
    observer.observe(capture);

    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    const video = videoRef.current;

    if (!video || !showVideo) {
      return;
    }

    void video.play().catch(() => undefined);

    return () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [showVideo, videoPath, baseUrl]);

  return (
    <div ref={captureRef} className={css(styles, 'capture')} data-capture-preview>
      {posterAvailable ? (
        <img
          src={`${baseUrl}${media.poster}`}
          width={media.width}
          height={media.height}
          alt={`The running ${title} example`}
          loading="lazy"
          decoding="async"
          onError={() => setFailedImage(media.poster)}
        />
      ) : (
        <div className={css(styles, 'unavailable')}>
          <span>Preview unavailable</span>
          <span>Open the example to explore it.</span>
        </div>
      )}
      {showVideo && media && (
        <video
          ref={videoRef}
          src={`${baseUrl}${videoPath}`}
          poster={`${baseUrl}${media.poster}`}
          muted
          loop
          playsInline
          preload="none"
          aria-hidden="true"
          disablePictureInPicture
          onError={() => setFailedVideo(media.video ?? null)}
        />
      )}
    </div>
  );
};
