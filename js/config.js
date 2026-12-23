// Every tunable number in the game. Distances are metres, times are seconds,
// speeds are metres per second and angles are degrees unless a name says otherwise.

export const CONFIG = {
  step: 1 / 30,
  cell: 2,

  match: {
    lengthsMinutes: [5, 10, 30],
    defaultMinutes: 10,
    placementPlayerKiller: 60, // longest placement phase when a person plays a killer
    placementPlayerSurvivor: 15, // briefing when no person plays a killer
  },

  survivor: {
    radius: 0.35,
    hp: 100,
    walk: 3.0,
    sprint: 5.3,
    staminaMax: 5, // seconds of sprinting
    staminaRegen: 0.5, // stamina seconds regained per second when not sprinting
    hitBoost: 1.3, // speed multiplier just after being hit
    hitBoostTime: 1.2,
    interactReach: 2.4,
  },

  killer: {
    radius: 0.4,
    attackRange: 2.2,
    attackCone: 70, // full angle
    attackCooldown: 1.4,
    attackSlow: 0.4, // speed multiplier just after landing a hit
    attackSlowTime: 1.0,
    stunImmunity: 3, // after a stun ends
    sight: 18,
    sightCone: 120,
    hearing: 12, // sprinting or working survivors
    interactReach: 2.4,
    speakTime: 2.5,
    speakCooldown: 6,
    speakRange: 25,
    minPartSpacing: 4,
  },

  killers: {
    phantom: {
      name: 'Phantom', speed: 4.9, damage: 34,
      ability: { name: 'Phase dash', cooldown: 18, distance: 8 },
      parts: {
        shroud: { name: 'Shroud', effect: 'A faint outline shows without mirrors' },
        feet: { name: 'Feet', effect: 'Speed -20%', speed: 0.8 },
        eyes: { name: 'Eyes', effect: 'Sight -40%', sight: 0.6 },
      },
    },
    butcher: {
      name: 'Butcher', speed: 4.5, damage: 50,
      ability: { name: 'Frenzy', cooldown: 30, duration: 5, speed: 1.35, attackCooldown: 0.5 },
      parts: {
        arm: { name: 'Arm', effect: 'Damage -35%', damage: 0.65 },
        heart: { name: 'Heart', effect: 'Frenzy lasts half as long', abilityDuration: 0.5 },
        legs: { name: 'Legs', effect: 'Speed -20%', speed: 0.8 },
      },
    },
    banshee: {
      name: 'Banshee', speed: 4.6, damage: 34,
      ability: { name: 'Scream', cooldown: 28, range: 15, reveal: 4, blur: 3 },
      parts: {
        tongue: { name: 'Tongue', effect: 'Scream range halved', abilityRange: 0.5 },
        ears: { name: 'Ears', effect: 'Cannot hear survivors', hearing: 0 },
        hands: { name: 'Hands', effect: 'Lifts the relic and sabotages at half speed', handling: 0.5 },
      },
    },
    doppelganger: {
      name: 'Doppelganger', speed: 4.6, damage: 40,
      ability: { name: 'Disguise', cooldown: 30, duration: 10 },
      parts: {
        face: { name: 'Face', effect: 'Disguise lasts half as long', abilityDuration: 0.5 },
        skin: { name: 'Skin', effect: 'Disguise no longer silences warnings' },
        legs: { name: 'Legs', effect: 'Speed -20%', speed: 0.8 },
      },
    },
  },

  survivors: {
    seer: {
      name: 'Seer', role: 'info',
      ability: { name: 'Third eye', cooldown: 60, duration: 3 },
    },
    scavenger: {
      name: 'Scavenger', role: 'info', taskSpeed: 1.35,
      ability: { name: 'Sense flesh', cooldown: 45, duration: 6 },
    },
    vigilante: {
      name: 'Vigilante', role: 'defender',
      ability: { name: 'Shove', cooldown: 35, range: 3, cone: 100, stun: 2 },
    },
    warden: {
      name: 'Warden', role: 'defender', discount: { trap: 0.5, fakeDoor: 0.5 },
      ability: { name: 'Seal the base', cooldown: 90, duration: 8 },
    },
  },

  mirror: {
    shard: { cost: 4, range: 8, width: 0.6, height: 0.9 },
    standing: { cost: 10, range: 12, width: 1.4, height: 2.1 },
    great: { range: 14, width: 4, height: 3 },
    cone: 120, // full angle in front of the glass that it can reflect
    placeDistance: 1.6,
    minSpacing: 1.5,
    sightingLinger: 1.5, // how long a map dot stays after the killer leaves the glass
    sabotage: 2.5,
    cleanse: 3,
    greatSabotage: 4,
    greatSabotageLoss: 8,
    greatSabotageCooldown: 30, // per killer
  },

  passage: {
    maxDistance: 30,
    facingTolerance: 20, // how far off directly facing each mirror may be
    enterTime: 0.8,
    cooldown: 10, // per killer
  },

  relic: {
    liftAtFull: 20, // Great Mirror at 100%
    liftAtZero: 3, // Great Mirror at 0%
    liftDropped: 1.5,
    returnTime: 2,
    carrySpeed: 0.75,
    deliverRange: 2,
    baseSpeedAtFull: 0.5, // killer speed multiplier in the base at 100%, rising to 1 at 0%
  },

  part: { destroy: 5 },

  book: { read: 12, weaken: 40, respawn: 90 },

  tasks: {
    soloCount: 5, soloTime: 6, soloPay: 40,
    duoCount: 2, duoTime: 8, duoPay: 90,
    respawn: 12, // before a finished task reappears somewhere else
  },

  items: {
    // price in $, carry = most you can hold, perMatch = most you can buy
    salt: { name: 'Salt', price: 50, carry: 1, perMatch: 2, stun: 3, range: 6, cone: 50 },
    medkit: { name: 'Medkit', price: 60, carry: 2, heal: 50 },
    trap: { name: 'Snare trap', price: 75, carry: 2, root: 5, radius: 0.8, placeDistance: 1.2, reveal: 5 },
    fakeDoor: { name: 'Fake door', price: 100, carry: 1, placeDistance: 3, trigger: 1.0 },
    glue: { name: 'Mirror glue', price: 100, carry: 1, repair: 15 },
    dagger: { name: 'Silver dagger', price: 220, carry: 3, uses: 3, stun: 6, range: 2.5, cone: 80 },
    // Broken off the Great Mirror rather than bought with money
    shard: { name: 'Mirror shard', price: 0, carry: 3 },
    standing: { name: 'Standing mirror', price: 0, carry: 1 },
  },
  itemOrder: ['shard', 'standing', 'salt', 'dagger', 'trap', 'fakeDoor', 'medkit', 'glue'],

  warnings: {
    heartbeatRange: 22, bpmFar: 60, bpmNear: 170,
    distortionRange: 14, distortionFull: 2,
    footstepRange: 6,
  },

  maze: { cols: 15, rows: 15 },

  purgatory: {
    time: 300,
    firstPuzzles: 3, // plus one for every earlier visit
    maxPuzzles: 5,
    reviveHp: 60,
    wrongPenalty: 15, // seconds lost for a wrong answer
    pedestalReach: 3,
    bot: { solveMin: 30, solveMax: 70, slipChance: 0.15, slipTime: 60 },
  },
};
