import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import papLogo from '../assets/PAP1_nobackground.webp';

interface SearchLoadingStateProps {
  mode?: 'text' | 'image' | 'category';
}

export function SearchLoadingState({ mode: _mode }: SearchLoadingStateProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLImageElement>(null);
  const [percent, setPercent] = useState(0);

  useEffect(() => {
    setPercent(0);
    const startTime = performance.now();
    let frameId = 0;

    const tick = (now: number) => {
      const elapsedSec = Math.max(0, (now - startTime) / 1000);
      // Naik mulus dari 0% -> 45% -> 75% -> 95% secara asimtotik selama proses berjalan
      const progress = Math.min(95, Math.floor(96 * (1 - Math.exp(-elapsedSec / 1.45))));
      setPercent((prev) => (progress > prev ? progress : prev));
      if (progress < 95) {
        frameId = window.requestAnimationFrame(tick);
      }
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [_mode]);

  useEffect(() => {
    const container = containerRef.current;
    const logo = logoRef.current;
    if (!container || !logo) return;

    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.fromTo(
        container,
        { opacity: 0, y: 8 },
        { opacity: 1, y: 0, duration: 0.22, ease: 'power2.out' }
      );
      gsap.fromTo(
        logo,
        { opacity: 0.15, scale: 0.96 },
        {
          opacity: 1,
          scale: 1,
          duration: 0.85,
          ease: 'sine.inOut',
          repeat: -1,
          yoyo: true,
        }
      );
    });
    mm.add('(prefers-reduced-motion: reduce)', () => {
      gsap.set(container, { opacity: 1, y: 0 });
      gsap.set(logo, { opacity: 1, scale: 1 });
    });

    return () => mm.revert();
  }, []);

  return (
    <div
      ref={containerRef}
      role="status"
      aria-live="polite"
      aria-label="Memuat hasil pencarian"
      className="my-6 flex flex-col items-center justify-center rounded-[8px] border border-[#E4E4E7] bg-white/95 px-6 py-10 text-center"
    >
      <div className="flex h-16 w-[180px] sm:h-20 sm:w-[210px] items-center justify-center overflow-hidden">
        <img
          ref={logoRef}
          src={papLogo}
          alt="PaP Asist"
          width={2000}
          height={2000}
          className="h-[220px] w-[220px] sm:h-[250px] sm:w-[250px] max-w-none select-none object-contain"
        />
      </div>

      <span className="tabular-nums mt-2 text-lg sm:text-xl font-bold tracking-tight text-[#18181B]">
        {percent}%
      </span>

      <div className="mt-2.5 h-1 w-28 overflow-hidden rounded-full bg-[#F4F4F5]">
        <div
          className="h-full rounded-full bg-[#CC0000] transition-all duration-150"
          style={{ width: `${Math.max(4, percent)}%` }}
        />
      </div>
    </div>
  );
}
