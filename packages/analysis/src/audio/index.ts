// Audio-side analysis (P3 slice A). Pure modules + types + the main-thread worker clients only: nothing here imports
// onnxruntime-web (ortVad / ortEmbedder / localPipeline are imported by the workers and by Bun scripts directly).
export * from './types';
export * from './fbank';
export * from './silero';
export * from './regions';
export * from './windowing';
export * from './history';
export * from './pipeline';
export * from './models';
export * from './chunker';
export * from './client';
export { ensureVad, shutdownAnalysis, type AnalysisOptions, type WorkerLike } from './workerClient';
