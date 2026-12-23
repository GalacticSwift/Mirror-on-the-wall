// PLACEHOLDER: neutral answers so other modules can be built in parallel. Replaced by its owner.
import { CONFIG } from '../config.js';

export const useAbility = () => false;
export const placePart = () => false;
export const partPose = (state, killer) => ({ x: killer.x, z: killer.z, yaw: killer.yaw, valid: false, reason: '' });
export const partIntact = () => true;
export const speedFactor = () => 1;
export const damageFor = (state, killer) => CONFIG.killers[killer.cls].damage;
export const attackCooldownFor = () => CONFIG.killer.attackCooldown;
export const sightRange = () => CONFIG.killer.sight;
export const hearingRange = () => CONFIG.killer.hearing;
export const handlingFactor = () => 1;
export const isDisguised = () => false;
export const showsOutline = () => false;
