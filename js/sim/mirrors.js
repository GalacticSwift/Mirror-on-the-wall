// PLACEHOLDER: neutral answers so other modules can be built in parallel. Replaced by its owner.
import { CONFIG } from '../config.js';

export const mirrorPose = (state, actor) => ({ x: actor.x, z: actor.z, yaw: actor.yaw, valid: false, reason: '', links: null });
export const placeMirror = () => false;
export const takeFromGreat = () => false;
export const findPassages = () => [];
export const mirrorShows = () => false;
export const mirrorView = () => [];
export const liftDuration = () => CONFIG.relic.liftAtFull;
export const baseSpeedFactor = () => 1;
export const repairGreat = () => {};
export const visibleKillers = () => [];
