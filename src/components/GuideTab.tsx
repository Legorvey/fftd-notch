import { useRef, useState, type RefObject } from 'react';
import { motion, useScroll, useTransform } from 'motion/react';
import { MOTION_DURATION, MOTION_EASE } from '../motion/tokens';

interface GuideTabProps {
  onTrySample?: () => void;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  reducedMotion?: boolean;
}

interface GuideStep {
  id: number;
  title: string;
  summary: string;
  detail: string;
}

const GUIDE_STEPS: ReadonlyArray<GuideStep> = [
  {
    id: 1,
    title: 'Repeating lines appear on the photo',
    summary: 'Lines, grids, or screen stripes repeat across the picture.',
    detail:
      'Photos of screens, old scans, or electrical noise often show repeating lines across the image.',
  },
  {
    id: 2,
    title: 'The pattern map turns lines into dots',
    summary: 'Each repeating line pattern appears as two bright dots.',
    detail:
      'The app maps repeating patterns into bright dots placed symmetrically around the center of the map.',
  },
  {
    id: 3,
    title: 'Picking dots blocks only the lines',
    summary: 'The filter softens only the selected pattern dots.',
    detail:
      'When you click one dot, its matching mirror dot is selected automatically so the cleaned photo stays balanced.',
  },
  {
    id: 4,
    title: 'The app rebuilds a clean photo',
    summary: 'Repeating lines disappear while edges stay sharp.',
    detail:
      'Because only the line pattern is removed, faces and textures stay much sharper than with a simple blur filter.',
  },
  {
    id: 5,
    title: 'Cleanup width balances sharpness',
    summary: 'Adjust Cleanup width if faint lines remain.',
    detail:
      'A small width leaves faint lines behind. A very large width softens real photo detail.',
  },
  {
    id: 6,
    title: 'Compare before and after',
    summary: 'Use the split slider to check your result.',
    detail:
      'Add a clean original photo of the same size if you also want to measure quality scores.',
  },
];

export function GuideTab({
  onTrySample,
  scrollContainerRef,
  reducedMotion = false,
}: GuideTabProps) {
  const [activeStep, setActiveStep] = useState(0);
  const heroRef = useRef<HTMLDivElement | null>(null);
  const { scrollYProgress } = useScroll({
    target: heroRef,
    container: scrollContainerRef,
    offset: ['start start', 'end start'],
  });
  const diagramY = useTransform(scrollYProgress, [0, 1], reducedMotion ? [0, 0] : [0, -18]);
  const current = GUIDE_STEPS[activeStep] ?? GUIDE_STEPS[0]!;

  return (
    <section
      id="panel-guide"
      role="tabpanel"
      aria-labelledby="tab-guide"
      className="section-stack"
    >
      <div ref={heroRef} className="workspace-hero">
        <div>
          <h2 className="page-heading">How to clean your photos</h2>
          <p className="page-lead">
            Pick the right mode for your photo problem. Everything runs privately on your device.
          </p>
        </div>
        {onTrySample ? (
          <button type="button" className="btn btn-primary" onClick={onTrySample}>
            Try a sample photo
          </button>
        ) : (
          <div className="telemetry-pill">Help</div>
        )}
      </div>

      <div className="guide-grid">
        <article className="panel">
          <h3 className="panel-title">Which mode to use</h3>
          <ul className="guide-list">
            <li>
              <strong>Low Light (Camera)</strong>: cleans dark grain and purple or green color blotches, fixes indoor color tint, and brightens dark shadows.
            </li>
            <li>
              <strong>Remove Lines (Camera or Photo Lab)</strong>: removes repeating stripes, scan lines, and screen grid patterns.
            </li>
            <li>
              <strong>Remove Dots (Camera)</strong>: removes tiny bright or dark speckles and hot pixels.
            </li>
          </ul>
        </article>

        <article className="panel">
          <h3 className="panel-title">What this tool cannot fix</h3>
          <ul className="guide-list">
            <li>
              <strong>Out-of-focus or shaky blur</strong>: lens blur and motion blur cannot be made sharp with these filters.
            </li>
            <li>
              <strong>No AI face rebuild</strong>: this app uses clean math filters only. It does not invent missing details or faces.
            </li>
            <li>
              <strong>File limits</strong>: Photo Lab accepts PNG, JPG, WebP, and PGM files up to 2048 px (max 20 MB).
            </li>
          </ul>
        </article>
      </div>

      <div className="panel section-stack stack-md">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h3 className="panel-title">How line removal works in 6 steps</h3>
            <p className="panel-subtitle">
              Select a step to see how repeating lines are separated from real photo details.
            </p>
          </div>
          <span className="mono-value">
            Step {current.id} / {GUIDE_STEPS.length}
          </span>
        </div>

        <div className="guide-stepper" role="tablist" aria-label="Line removal steps">
          {GUIDE_STEPS.map((step, idx) => (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={activeStep === idx}
              className={`guide-step-btn${activeStep === idx ? ' is-active' : ''}`}
              onClick={() => setActiveStep(idx)}
            >
              <span className="mono-value">0{step.id}</span>
              <span>{step.title}</span>
            </button>
          ))}
        </div>

        <motion.div
          key={current.id}
          className="guide-step-detail"
          style={{ y: diagramY }}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: MOTION_DURATION.state, ease: MOTION_EASE.reveal }}
        >
          <div>
            <h4 className="guide-step-heading">
              {current.id}. {current.title}
            </h4>
            <p className="guide-step-summary">{current.summary}</p>
            <p className="guide-step-body">{current.detail}</p>
          </div>
          <div className="guide-step-nav">
            <button
              type="button"
              className="btn btn-compact"
              disabled={activeStep === 0}
              onClick={() => setActiveStep((s) => Math.max(0, s - 1))}
            >
              Previous
            </button>
            <button
              type="button"
              className="btn btn-compact btn-primary"
              disabled={activeStep === GUIDE_STEPS.length - 1}
              onClick={() => setActiveStep((s) => Math.min(GUIDE_STEPS.length - 1, s + 1))}
            >
              Next
            </button>
          </div>
        </motion.div>
      </div>

      <details className="advanced-disclosure panel">
        <summary className="advanced-summary">
          Technical DSP details (2D FFT coordinates and filter equation)
        </summary>
        <div className="advanced-body guide-grid">
          <article>
            <h3 className="panel-title">Spectrum coordinates and symmetry</h3>
            <ul className="guide-list">
              <li>
                <strong>Horizontal axis (x)</strong> is spectrum column. <strong>Vertical axis (y)</strong> is spectrum row after <code>fftshift</code>.
              </li>
              <li>
                <strong>DC center (zero frequency)</strong> sits at <code>(floor(H / 2), floor(W / 2))</code>, marked by the cyan <code>+</code> crosshair. Do not place a notch on DC.
              </li>
              <li>
                <strong>Conjugate symmetry</strong>: every peak at <code>(cy, cx)</code> pairs with <code>((2*dc_y - cy) mod H, (2*dc_x - cx) mod W)</code>.
              </li>
              <li>
                <strong>Sinusoid frequency (u, v)</strong>: appears at bin <code>(dc_y + v, dc_x + u)</code> and <code>(dc_y - v, dc_x - u)</code>.
              </li>
            </ul>
          </article>

          <article>
            <h3 className="panel-title">Gaussian Notch-Reject Equation</h3>
            <p className="panel-subtitle">
              For each notch center <code>(p_y, p_x)</code>, its conjugate pair, and width <code>sigma &gt; 0</code>:
            </p>
            <pre className="formula-block">
{`H(y, x) = Π [ 1 - exp(-(dy^2 + dx^2) / (2 * sigma^2)) ]
I_restored = Re(IFFT2(ifftshift(F_shift * H)))`}
            </pre>
            <p className="panel-subtitle">
              <code>dy</code> and <code>dx</code> are periodic distances in the frequency grid. All Photo Lab calculations run locally in <code>Float64</code> inside a Web Worker.
            </p>
          </article>
        </div>
      </details>
    </section>
  );
}
