// The final pass over the picture: edge distortion as killers close in, static when they speak.
import * as THREE from 'three';

export class Post {
  constructor(renderer) {
    this.renderer = renderer;
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 2 });
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.uniforms = {
      tScene: { value: this.target.texture },
      time: { value: 0 },
      aspect: { value: 1 },
      distort: { value: 0 }, // 0..1, how close the nearest killer is
      pulse: { value: 0 }, // 0..1, one spike per heartbeat
      voice: { value: 0 }, // 0..1, a killer is speaking
      hurt: { value: 0 },
      blur: { value: 0 },
      hunter: { value: 0 }, // 1 when playing a killer
      ghost: { value: 0 }, // 1 in purgatory or while spectating
      fade: { value: 1 },
      calm: { value: 0 }, // 1 = reduced flashing
      exposure: { value: 2.3 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      depthTest: false,
      depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */`
        varying vec2 vUv;
        uniform sampler2D tScene;
        uniform float time, aspect, distort, pulse, voice, hurt, blur, hunter, ghost, fade, calm, exposure;

        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        // Soft shoulder, no toe: the house is dim, and shadows must stay readable.
        vec3 tone(vec3 x) { return 1.0 - exp(-x * exposure); }

        void main() {
          vec2 p = (vUv - 0.5) * vec2(aspect, 1.0) / max(aspect, 1.0) * 2.0;
          float r = length(p);
          float strength = 1.0 - 0.55 * calm;

          // The clear area in the middle shrinks as the killer gets closer.
          float inner = mix(1.0, 0.3, pow(distort, 0.7));
          float edge = smoothstep(inner, inner + 0.55, r) * smoothstep(0.0, 0.12, distort);
          vec2 swirl = vec2(noise(p * 5.0 + vec2(0.0, time * 0.9)), noise(p * 5.0 + vec2(7.3, -time * 0.8))) - 0.5;
          swirl += (vec2(noise(p * 14.0 + time * 2.2), noise(p * 14.0 - time * 2.0)) - 0.5) * 0.4;
          vec2 uv = vUv + swirl * edge * (0.07 + 0.15 * distort) * strength;
          uv -= p * edge * 0.05 * distort * (0.6 + 0.8 * pulse * strength);

          // Speech tears the picture sideways in bands.
          float band = step(0.72, noise(vec2(floor(vUv.y * 26.0), floor(time * 16.0))));
          uv.x += band * voice * strength * (hash(vec2(floor(vUv.y * 26.0), floor(time * 16.0))) - 0.5) * 0.09;
          uv = clamp(uv, 0.001, 0.999);

          float split = (0.008 + 0.018 * distort) * edge + 0.006 * voice * strength;
          vec2 dir = normalize(p + 0.0001) * split;
          vec3 c = vec3(texture2D(tScene, uv + dir).r, texture2D(tScene, uv).g, texture2D(tScene, uv - dir).b);

          if (blur > 0.01) {
            vec3 sum = c;
            for (int i = 0; i < 10; i++) {
              float a = float(i) * 0.628 + time;
              sum += texture2D(tScene, clamp(uv + vec2(cos(a), sin(a) * aspect) * 0.022 * blur, 0.001, 0.999)).rgb;
            }
            c = sum / 11.0;
          }

          c = tone(c);
          float grey = dot(c, vec3(0.3, 0.59, 0.11));
          c = mix(c, vec3(grey) * vec3(0.72, 0.86, 1.1), ghost * 0.75);
          c = mix(c, vec3(grey * 1.35, grey * 0.62, grey * 0.55), hunter * 0.42);

          // Dark, breathing edges.
          c *= 1.0 - smoothstep(0.55, 1.5, r) * 0.55;
          // Colour drains and darkness creeps in with every heartbeat.
          c = mix(c, vec3(dot(c, vec3(0.3, 0.59, 0.11))) * vec3(1.15, 0.85, 0.85), edge * 0.6);
          c *= 1.0 - edge * (0.25 + 0.35 * distort + 0.3 * pulse * strength);
          c = mix(c, vec3(0.32, 0.015, 0.02), smoothstep(0.35, 1.25, r) * clamp(hurt, 0.0, 1.0) * 0.8);

          c += vec3(0.085, 0.0, 0.004) * voice * strength * smoothstep(0.25, 1.2, r) * (0.6 + 0.4 * sin(time * mix(13.0, 4.0, calm)));
          gl_FragColor = vec4(c * fade, 1.0);
          #include <colorspace_fragment>
          // Grain goes on last, in display space, or it swamps the shadows.
          float grain = hash(vUv * 913.0 + fract(time) * 71.0) - 0.5;
          gl_FragColor.rgb += grain * (0.022 + 0.34 * voice * strength * (0.4 + 0.6 * smoothstep(0.2, 1.1, r)));
        }`,
    });
    this.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  }

  setSize(w, h, ratio) {
    this.target.setSize(Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)));
    this.uniforms.aspect.value = w / h;
  }

  render(scene, camera) {
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
  }
}
