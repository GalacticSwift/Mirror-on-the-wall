// PLACEHOLDER: neutral answers so other modules can be built in parallel. Replaced by its owner.
import { CONFIG } from '../config.js';

export const priceFor = (actor, itemKey) => CONFIG.items[itemKey].price;
export const canBuy = () => ({ ok: false, reason: '' });
export const buy = () => false;
export const useSelected = () => false;
export const itemPose = (state, actor) => ({ x: actor.x, z: actor.z, yaw: actor.yaw, valid: false, reason: '' });
