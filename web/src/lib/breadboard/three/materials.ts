/**
 * What the 3D board is drawn with: the materials, and the little of each
 * that three.js does not have. A shader is changed at one named line of its
 * own, and says why; nothing here draws a pass of its own.
 */

import {
	AdditiveBlending,
	BufferAttribute,
	Color,
	CustomBlending,
	InstancedBufferGeometry,
	InstancedBufferAttribute,
	MeshBasicMaterial,
	MeshStandardMaterial,
	NormalBlending,
	OneFactor,
	ShaderMaterial,
	ShadowMaterial,
	SrcColorFactor,
	Vector3,
	type CanvasTexture,
	type DataTexture,
	type SpriteMaterial
} from 'three';

/** Put code where a shader has a line; a line that is gone is an error, not a material that quietly looks wrong. */
function at(source: string, line: string, code: string): string {
	if (!source.includes(line)) throw new Error(`no ${line} in the shader`);
	return source.replace(line, code);
}

/** Every solid thing: its vertices say its colour, how rough it is and whether it is metal. */
export function solidMaterial(): MeshStandardMaterial {
	const material = new MeshStandardMaterial({ vertexColors: true });
	material.onBeforeCompile = (shader) => {
		shader.vertexShader = at(shader.vertexShader, 'void main() {', 'attribute vec2 finish;\nvarying vec2 vFinish;\nvoid main() {\n\tvFinish = finish;');
		shader.fragmentShader = at(shader.fragmentShader, 'void main() {', 'varying vec2 vFinish;\nvoid main() {');
		shader.fragmentShader = at(shader.fragmentShader, '#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;');
		shader.fragmentShader = at(shader.fragmentShader, '#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.y;');
	};
	return material;
}

/** A painted face. Its vertices are white, or part of the way to the colour it is marked with. */
export function printMaterial(map: CanvasTexture, clear: boolean): MeshStandardMaterial {
	const material = new MeshStandardMaterial({ map, vertexColors: true, roughness: 0.6, metalness: 0 });
	// A label can have nothing round its paint.
	if (clear) {
		material.transparent = true;
		material.depthWrite = false;
	}
	return material;
}

/**
 * An LED's lens. One that is seen through colours what is behind it, as
 * tinted plastic does, and adds the light that falls on it: the frame there
 * is multiplied by the lens's colour and the same colour added, so white
 * behind it turns its colour and dark behind it stays dark. Its highlights
 * are whole. Darker at its edge, where it is looked at through more of it.
 */
export function lensMaterial(colour: string, clear: boolean): MeshStandardMaterial {
	const material = new MeshStandardMaterial({ color: colour, roughness: clear ? 0.1 : 0.35, metalness: 0 });
	if (!clear) return material;
	material.transparent = true;
	material.blending = CustomBlending;
	material.blendSrc = OneFactor;
	material.blendDst = SrcColorFactor;
	material.onBeforeCompile = (shader) => {
		shader.fragmentShader = at(
			shader.fragmentShader,
			'#include <opaque_fragment>',
			/* glsl */ `
	float rim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
	outgoingLight = totalDiffuse * mix(1.0, 0.45, rim) + 0.7 * totalSpecular;
#include <opaque_fragment>`
		);
	};
	return material;
}

/** What a lit lens gives off, and from where. */
export interface LightLook {
	/** Where its die is, and how far from it the light is still strong. */
	die: Vector3;
	reach: { value: number };
	/** Its colour, linear, and how lit it is: 1 for as much as a frame can show. */
	hue: Color;
	level: { value: number };
}

/**
 * The light in a lit lens, over the lens itself: brightest where the sight
 * line passes nearest the die and nearly white there, its own colour round
 * that, deep at the edge. It is a light inside something from any side, with
 * no pass after the frame.
 */
export function lightMaterial(look: LightLook): ShaderMaterial {
	return new ShaderMaterial({
		transparent: true,
		depthWrite: false,
		polygonOffset: true,
		polygonOffsetFactor: -1,
		polygonOffsetUnits: -2,
		uniforms: { die: { value: look.die }, reach: look.reach, hue: { value: look.hue }, level: look.level },
		vertexShader: /* glsl */ `
varying vec3 vPlace;
varying vec3 vFace;
void main() {
	vPlace = (modelMatrix * vec4(position, 1.0)).xyz;
	vFace = normal;
	// Worked out as the lens's own is, so the two are at one depth.
	vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
	gl_Position = projectionMatrix * mvPosition;
}`,
		fragmentShader: /* glsl */ `
uniform vec3 die;
uniform float reach;
uniform vec3 hue;
uniform float level;
varying vec3 vPlace;
varying vec3 vFace;
void main() {
	vec3 look = normalize(vPlace - cameraPosition);
	float facing = clamp(-dot(normalize(vFace), look), 0.0, 1.0);
	float past = length(cross(look, die - vPlace)) / reach;
	float core = exp(-1.4 * past * past);
	float hot = exp(-5.0 * past * past) * clamp(level, 0.0, 1.0);
	// Deeper than its own colour at the edge, that colour round the die, and white on it.
	vec3 deep = pow(hue, vec3(1.7));
	vec3 light = mix(deep, hue, core) * (0.75 + 0.6 * core) * mix(0.5, 1.0, facing);
	light = mix(light, vec3(1.0), 0.88 * hot);
	gl_FragColor = vec4(light, smoothstep(0.0, 0.3, level) * 0.9 + 0.08 * clamp(level, 0.0, 1.0));
	#include <colorspace_fragment>
}`
	});
}

/** A line, a crack: its own colour, whatever the light. */
export function markMaterial(): MeshBasicMaterial {
	return new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
}

/** How dark the patch of shadow under a thing is at its middle. */
const PATCH_STRENGTH = 0.5;

/** The soft dark patches where things sit: `patch` is a point's place in its own patch, 0 at its middle and 1 at its edge, and where in it the fading starts. */
export function patchMaterial(): ShaderMaterial {
	return new ShaderMaterial({
		transparent: true,
		depthWrite: false,
		vertexShader: /* glsl */ `
attribute vec4 patchAt;
varying vec4 vPatch;
void main() {
	vPatch = patchAt;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
		fragmentShader: /* glsl */ `
varying vec4 vPatch;
void main() {
	vec2 off = max(abs(vPatch.xy) - vPatch.zw, 0.0) / max(1.0 - vPatch.zw, 1e-3);
	float fade = 1.0 - smoothstep(0.0, 1.0, length(off));
	gl_FragColor = vec4(0.0, 0.0, 0.0, ${PATCH_STRENGTH.toFixed(2)} * fade * fade);
}`
	});
}

/**
 * The table: the page's own colour, with a pool of light where the board is
 * that is gone before the table ends, so it has no edge. It takes shadows.
 */
export function tableMaterial(): { material: ShadowMaterial; pool: Color; half: { value: number }; middle: Vector3 } {
	const pool = new Color();
	const middle = new Vector3();
	const half = { value: 1 };
	const material = new ShadowMaterial({ toneMapped: false, transparent: false });
	material.onBeforeCompile = (shader) => {
		shader.uniforms.pool = { value: pool };
		shader.uniforms.middle = { value: middle };
		shader.uniforms.halfWidth = half;
		shader.vertexShader = at(shader.vertexShader, 'void main() {', 'varying vec3 vPlace;\nvoid main() {');
		shader.vertexShader = at(shader.vertexShader, '#include <project_vertex>', '#include <project_vertex>\n\tvPlace = (modelMatrix * vec4(transformed, 1.0)).xyz;');
		shader.fragmentShader = at(
			shader.fragmentShader,
			'void main() {',
			'uniform vec3 pool;\nuniform vec3 middle;\nuniform float halfWidth;\nvarying vec3 vPlace;\nvoid main() {'
		);
		shader.fragmentShader = at(
			shader.fragmentShader,
			'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );',
			/* glsl */ `
	float away = clamp(length((vPlace - middle).xz * vec2(1.0, 1.25)) / halfWidth, 0.0, 1.0);
	float lit = pow(1.0 - away * away, 2.0);
	vec3 top = mix(color, pool, lit) * mix(1.0, getShadowMask(), 0.62 * lit);
	gl_FragColor = vec4(top, 1.0);`
		);
		// A slow fade in so dark a colour shows its steps: a grain under one of them hides it.
		shader.fragmentShader = at(
			shader.fragmentShader,
			'#include <colorspace_fragment>',
			'#include <colorspace_fragment>\n\tgl_FragColor.rgb += (rand(gl_FragCoord.xy) - 0.5) / 255.0;'
		);
	};
	return { material, pool, half, middle };
}

/** How wide the rounded edge of a hole is, as a part of the hole. */
const HOLE_EDGE = 0.13;

/**
 * Holes: each a square with a well drawn in it, its walls and its floor found
 * from the way it is looked at, and a rounded edge. Two faces a hole, all in
 * one call. A hole the editor or a run tints has its colour all the way
 * down, so it is read from any side.
 */
export function holeMaterial(): ShaderMaterial {
	return new ShaderMaterial({
		transparent: true,
		depthWrite: false,
		vertexShader: /* glsl */ `
attribute vec4 place;
attribute vec4 ink;
varying vec2 vAt;
varying vec3 vLook;
varying vec4 vInk;
void main() {
	vec3 here = place.xyz + position * place.w;
	vAt = 2.0 * position.xz;
	vLook = (here - cameraPosition) / (0.5 * place.w);
	vInk = ink;
	gl_Position = projectionMatrix * viewMatrix * vec4(here, 1.0);
}`,
		fragmentShader: /* glsl */ `
varying vec2 vAt;
varying vec3 vLook;
varying vec4 vInk;
const float EDGE = ${(1 - 2 * HOLE_EDGE).toFixed(3)};
const float DEEP = 2.6;
void main() {
	float off = max(abs(vAt.x), abs(vAt.y));
	if (off > EDGE) {
		// The rounded edge slopes into the hole: with the key light at the front left, its back and right are paler than the face.
		float shade = abs(vAt.x) > abs(vAt.y) ? -0.6 * sign(vAt.x) : 0.7 * sign(vAt.y);
		float fade = smoothstep(0.0, 0.7, (1.0 - off) / (1.0 - EDGE));
		gl_FragColor = shade > 0.0 ? vec4(0.0, 0.0, 0.0, 0.34 * shade * fade) : vec4(1.0, 1.0, 1.0, -0.4 * shade * fade);
	} else {
		vec3 look = normalize(vLook);
		// How far down the sight line meets a wall, and the floor.
		vec2 wall = (EDGE * sign(look.xz) - vAt) * sign(look.xz) / max(abs(look.xz), 1e-5);
		float reach = min(wall.x, wall.y);
		float down = clamp(-look.y * reach / DEEP, 0.0, 1.0);
		float side = wall.x < wall.y ? 0.86 : 1.0;
		float dark = mix(1.5, 0.3, sqrt(down)) * side;
		float tinted = mix(1.05, 0.72, down) * side;
		gl_FragColor = vec4(vInk.rgb * mix(dark, tinted, vInk.a), 1.0);
	}
	#include <colorspace_fragment>
}`
	});
}

/** A square an instance, for so many holes: `place` is where each is and how wide, `ink` its colour and whether it is tinted. */
export function holeGeometry(count: number): { geometry: InstancedBufferGeometry; place: InstancedBufferAttribute; ink: InstancedBufferAttribute } {
	const geometry = new InstancedBufferGeometry();
	geometry.setAttribute('position', new BufferAttribute(new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5]), 3));
	geometry.setIndex([0, 2, 1, 2, 3, 1]);
	const place = new InstancedBufferAttribute(new Float32Array(4 * count), 4);
	const ink = new InstancedBufferAttribute(new Float32Array(4 * count), 4);
	geometry.setAttribute('place', place);
	geometry.setAttribute('ink', ink);
	geometry.instanceCount = count;
	return { geometry, place, ink };
}

/** A round soft light. One that faces the camera is added to what is behind it; one that lies on something colours it, as light on white plastic does. */
export function glowMaterial<T extends SpriteMaterial | MeshBasicMaterial>(material: T, face: DataTexture, lying: boolean): T {
	material.map = lying ? null : face;
	material.alphaMap = lying ? face : null;
	material.blending = lying ? NormalBlending : AdditiveBlending;
	material.transparent = true;
	material.depthWrite = false;
	material.toneMapped = false;
	return material;
}
