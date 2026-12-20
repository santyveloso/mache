import {
  Dithering,
  GrainGradient,
  MeshGradient,
  PaperTexture,
  Warp,
  Waves,
} from '@paper-design/shaders-react';
import type { ShaderConfig, ShaderKind } from '@shared/types';

export const SHADER_PRESETS: { kind: ShaderKind; label: string; config: ShaderConfig }[] = [
  {
    kind: 'mesh',
    label: 'Warm Mesh',
    config: { kind: 'mesh', colors: ['#f7f3eb', '#f3c6a5', '#d94e28', '#2c221e'], speed: 0.4, scale: 1, opacity: 1 },
  },
  {
    kind: 'grain',
    label: 'Grain Glow',
    config: { kind: 'grain', colorBack: '#121211', colors: ['#d94e28', '#f59e0b', '#fef3c7'], speed: 0.5, scale: 1, opacity: 1 },
  },
  {
    kind: 'dithering',
    label: 'Dither Print',
    config: { kind: 'dithering', colorBack: '#141413', colors: ['#d94e28'], speed: 0.4, scale: 0.8, opacity: 1 },
  },
  {
    kind: 'warp',
    label: 'Silk Warp',
    config: { kind: 'warp', colors: ['#111113', '#3b2f63', '#d94e28', '#f4f3ef'], speed: 0.35, scale: 1, opacity: 1 },
  },
  {
    kind: 'paper',
    label: 'Paper Grain',
    config: { kind: 'paper', colorBack: '#f4f1ea', colors: ['#e4ded0'], speed: 0, scale: 1, opacity: 1 },
  },
  {
    kind: 'waves',
    label: 'Ink Waves',
    config: { kind: 'waves', colorBack: '#161614', colors: ['#f4f3ef'], speed: 0.3, scale: 1, opacity: 1 },
  },
];

export function ShaderBackdrop({
  config,
  width,
  height,
}: {
  config: ShaderConfig;
  width: number;
  height: number;
}) {
  const style = {
    position: 'absolute' as const,
    inset: 0,
    width: `${width}px`,
    height: `${height}px`,
    opacity: config.opacity,
    pointerEvents: 'none' as const,
  };

  switch (config.kind) {
    case 'mesh':
      return <MeshGradient style={style} colors={config.colors} speed={config.speed} scale={config.scale} />;
    case 'grain':
      return (
        <GrainGradient
          style={style}
          colorBack={config.colorBack ?? '#121211'}
          colors={config.colors}
          speed={config.speed}
          scale={config.scale}
          softness={0.55}
          intensity={0.5}
          noise={0.25}
        />
      );
    case 'dithering':
      return (
        <Dithering
          style={style}
          colorBack={config.colorBack ?? '#141413'}
          colorFront={config.colors[0] ?? '#d94e28'}
          speed={config.speed}
          scale={config.scale}
          shape="sphere"
          type="4x4"
          size={2}
        />
      );
    case 'warp':
      return <Warp style={style} colors={config.colors} speed={config.speed} scale={config.scale} />;
    case 'paper':
      return (
        <PaperTexture
          style={style}
          colorBack={config.colorBack ?? '#f4f1ea'}
          scale={config.scale}
        />
      );
    case 'waves':
      return (
        <Waves
          style={style}
          colorBack={config.colorBack ?? '#161614'}
          colorFront={config.colors[0] ?? '#f4f3ef'}
          scale={config.scale}
        />
      );
  }
}
