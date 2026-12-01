export { render, RenderError, type RenderOptions, type RenderResult, type StepTiming } from "./render.js";
export { loadScriptFile, parseScript, validateScript, ScriptError } from "./script/load.js";
export { ScriptSchema, scriptJsonSchema, type Script, type Step, type Action } from "./script/schema.js";
export { Narrator, resolveVoiceOptions } from "./tts/index.js";
export { setupPiper, piperStatus, DEFAULT_PIPER_VOICE } from "./tts/piper.js";
export type { Cue } from "./render/subtitles.js";
