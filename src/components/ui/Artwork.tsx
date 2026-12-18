import { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';
import { sanitizeSafeImageUrl } from '../../services/playback/MediaUrlValidator';

interface ArtworkProps {
  src: string | null;
  alt: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  shape?: 'rounded' | 'circle';
  priority?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<ArtworkProps['size']>, string> = {
  xs: 'h-10 w-10',
  sm: 'h-12 w-12',
  md: 'h-14 w-14',
  lg: 'aspect-square w-full',
  xl: 'aspect-square w-full max-w-[340px]',
};

const RADIUS_CLASSES: Record<NonNullable<ArtworkProps['size']>, string> = {
  xs: 'rounded-lg',
  sm: 'rounded-lg',
  md: 'design-art',
  lg: 'design-art',
  xl: 'design-art',
};

export function Artwork({
  src,
  alt,
  size = 'sm',
  shape = 'rounded',
  priority = false,
  className = '',
}: ArtworkProps) {
  const [hasError, setHasError] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  // Reset image load/error state whenever the artwork source changes
  useEffect(() => {
    setHasError(false);
    setIsLoaded(false);
  }, [src]);

  const safeSrc = sanitizeSafeImageUrl(src, { allowBlob: true });
  const showFallback = !safeSrc || hasError;
  const radiusClass = shape === 'circle' ? 'rounded-full' : RADIUS_CLASSES[size];

  return (
    <div
      className={`relative overflow-hidden bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] shrink-0 flex items-center justify-center ${SIZE_CLASSES[size]} ${radiusClass} ${className}`}
    >
      {showFallback ? (
        <div
          className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[var(--bg-surface-hover)] via-[var(--bg-surface-elevated)] to-[var(--bg-canvas)] text-[var(--text-muted)]"
          aria-label={alt}
        >
          <Disc3 className="h-6 w-6 opacity-75" strokeWidth={1.5} />
        </div>
      ) : (
        <>
          {!isLoaded && (
            <div
              aria-hidden="true"
              className="absolute inset-0 animate-pulse bg-[var(--bg-surface-hover)]"
            />
          )}
          <img
            src={safeSrc}
            alt={alt}
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => setIsLoaded(true)}
            onError={() => setHasError(true)}
            className={`h-full w-full object-cover transition-opacity duration-200 ${
              isLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </>
      )}
    </div>
  );
}
