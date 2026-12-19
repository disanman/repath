/**
 * The 3D board on a canvas: pieces turned into meshes, a camera, two lights,
 * and a frame drawn only when something asked for one.
 *
 * The one file that needs a GPU. What it draws is decided before it: the
 * scene in `scene.ts`, the camera in `camera.ts`.
 */

import {
	BoxGeometry,
	BufferAttribute,
	BufferGeometry,
	CanvasTexture,
	Color,
	Curve,
	CylinderGeometry,
	DataTexture,
	DirectionalLight,
	ExtrudeGeometry,
	Group,
	HemisphereLight,
	InstancedMesh,
	LinearFilter,
	LinearMipmapLinearFilter,
	Material,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	MeshMatcapMaterial,
	Object3D,
	PerspectiveCamera,
	PlaneGeometry,
	Quaternion,
	Scene,
	Shape,
	SphereGeometry,
	SRGBColorSpace,
	Texture,
	TubeGeometry,
	Vector3,
	WebGLRenderer
} from 'three';
import { BOARD_COLOURS } from '../colours';
import { FIELD_OF_VIEW, type Frame } from './camera';
import { TINT, mixColour } from './marks';
import { BOARD_PRINT } from './models/board';
import { boundsOf } from './models/holder';
import { sphereDetail, type HoleSet, type Piece, type PieceTexture } from './pieces';
import { boardPrintCanvas, holderPrintCanvas } from './print';
import type { BoardScene } from './scene';
import type { Vec3 } from './space';

/** The most device pixels drawn for one CSS pixel. */
const MAX_PIXEL_RATIO = 2;

/** What the last frame cost, for the budget and for a check that an idle board draws nothing. */
export interface StageInfo {
	/** Frames drawn since the stage was made. */
	frames: number;
	calls: number;
	triangles: number;
	textures: number;
}

/** A path of points as a curve whose samples are the points themselves. */
class Polyline extends Curve<Vector3> {
	constructor(private readonly points: readonly Vec3[]) {
		super();
	}

	override getPoint(t: number, target = new Vector3()): Vector3 {
		const at = Math.min(Math.max(t, 0), 1) * (this.points.length - 1);
		const i = Math.min(Math.floor(at), this.points.length - 2);
		const [a, b] = [this.points[i], this.points[i + 1]];
		const f = at - i;
		return target.set(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
	}

	// By index, not by length: each point of the path is a ring of the tube,
	// and the ring faces the way the path goes at that point.
	override getPointAt(u: number, target?: Vector3): Vector3 {
		return this.getPoint(u, target);
	}

	override getTangentAt(u: number, target?: Vector3): Vector3 {
		return this.getTangent(u, target);
	}
}

/** A grey ball lit from the upper left: what a leg takes its shine from, with no environment to reflect. */
function matcap(): DataTexture {
	const size = 64;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const nx = (x / (size - 1)) * 2 - 1;
			const ny = (y / (size - 1)) * 2 - 1;
			const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
			const lit = Math.max(0, -0.45 * nx + 0.55 * ny + 0.7 * nz);
			const shine = Math.pow(lit, 12) * 0.5;
			const value = Math.round(255 * Math.min(1, 0.3 + 0.62 * lit + shine));
			data.set([value, value, value, 255], (y * size + x) * 4);
		}
	}
	const texture = new DataTexture(data, size, size);
	texture.colorSpace = SRGBColorSpace;
	texture.needsUpdate = true;
	return texture;
}

/** A hole's face: its colour, darker round the rim. */
function holeFace(): DataTexture {
	const size = 32;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
			const value = edge < 4 ? 150 : 255;
			data.set([value, value, value, 255], (y * size + x) * 4);
		}
	}
	const texture = new DataTexture(data, size, size);
	texture.colorSpace = SRGBColorSpace;
	texture.generateMipmaps = true;
	texture.minFilter = LinearMipmapLinearFilter;
	texture.needsUpdate = true;
	return texture;
}

/** A soft-edged patch: opaque in the middle, fading out over the last quarter to each edge. */
function softPatch(): DataTexture {
	const size = 64;
	const data = new Uint8Array(size * size * 4);
	const fade = (i: number) => {
		const edge = Math.min(i, size - 1 - i) / (size / 4);
		const t = Math.min(Math.max(edge, 0), 1);
		return t * t * (3 - 2 * t);
	};
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const value = Math.round(255 * fade(x) * fade(y));
			data.set([value, value, value, 255], (y * size + x) * 4);
		}
	}
	const texture = new DataTexture(data, size, size);
	texture.magFilter = LinearFilter;
	texture.minFilter = LinearFilter;
	texture.needsUpdate = true;
	return texture;
}

/** How dark the patch of shadow under a thing is at its middle. */
const SHADOW_STRENGTH = 0.38;

/** How a named texture is painted, or null for a name that is not one. */
function painterOf(name: string): (() => HTMLCanvasElement) | null {
	if (name === BOARD_PRINT) return () => boardPrintCanvas();
	const holder = /^holder-print\/(.+)$/.exec(name);
	if (holder) return () => holderPrintCanvas(holder[1]);
	return null;
}

export class Stage {
	readonly renderer: WebGLRenderer;
	readonly info: StageInfo = { frames: 0, calls: 0, triangles: 0, textures: 0 };
	/** Called after each frame, with what it cost. */
	onFrame: ((info: StageInfo) => void) | null = null;

	private readonly scene = new Scene();
	private readonly camera = new PerspectiveCamera((FIELD_OF_VIEW * 180) / Math.PI, 1, 1, 10000);
	/** Everything made from the board; emptied and made again when the board changes. */
	private readonly content = new Group();
	/** What `content` owns and must free. */
	private owned: Array<{ dispose(): void }> = [];
	private readonly geometries = new Map<string, BufferGeometry>();
	private readonly materials = new Map<string, Material>();
	private readonly textures = new Map<string, Texture>();
	private readonly metal = matcap();
	private readonly rim = holeFace();
	private readonly soft = softPatch();
	/** Each holder's holes as they are drawn, for the marks that recolour them. */
	private readonly holeMeshes = new Map<string, { mesh: InstancedMesh; keys: string[] }>();
	/** What the editor marks: frames, drawn over the board, and the holes in another colour. */
	private readonly marks = new Group();
	private markOwned: Array<{ dispose(): void }> = [];
	private marked: { pieces: readonly Piece[]; holes: ReadonlyMap<string, string> } = { pieces: [], holes: new Map() };
	/** Whether any hole is in a colour that is not its own. */
	private tinted = false;
	private queued = 0;
	private disposed = false;

	constructor(canvas: HTMLCanvasElement) {
		this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
		this.camera.matrixAutoUpdate = false;
		const sky = new HemisphereLight('#ffffff', '#8c919b', 2.1);
		const sun = new DirectionalLight('#ffffff', 1.5);
		sun.position.set(-0.45, 1, 0.55);
		this.scene.add(sky, sun, this.content, this.marks);
	}

	/** The colour of the table, which is everything the board does not cover. */
	setBackground(colour: string): void {
		this.renderer.setClearColor(new Color(colour), 1);
		this.invalidate();
	}

	resize(width: number, height: number, pixelRatio: number): void {
		if (width <= 0 || height <= 0) return;
		this.renderer.setPixelRatio(Math.min(pixelRatio, MAX_PIXEL_RATIO));
		this.renderer.setSize(width, height, false);
		this.camera.aspect = width / height;
		this.camera.updateProjectionMatrix();
		this.invalidate();
	}

	/** Put the camera where the rig says, `distance` from what it looks at. */
	setCamera(frame: Frame, distance: number): void {
		const { eye, right, up, back } = frame;
		this.camera.matrix
			.makeBasis(new Vector3(...right), new Vector3(...up), new Vector3(...back))
			.setPosition(eye[0], eye[1], eye[2]);
		this.camera.matrixWorldNeedsUpdate = true;
		// Near and far follow the distance, so the depth buffer is spent where the board is.
		this.camera.near = Math.max(distance / 50, 1);
		this.camera.far = distance * 12 + 4000;
		this.camera.updateProjectionMatrix();
		this.invalidate();
	}

	/** Draw this board from now on. */
	setScene(scene: BoardScene): void {
		this.clear();
		const batches = new Map<string, Piece[]>();
		for (const item of scene.items) {
			for (const piece of item.pieces) {
				const key = this.batchKey(piece);
				if (key) batches.set(key, [...(batches.get(key) ?? []), piece]);
				else this.content.add(this.single(piece));
			}
		}
		for (const [key, pieces] of batches) this.content.add(this.batch(key, pieces));
		for (const set of scene.holes) this.content.add(this.holes(set));
		// The holes are new, in their own colour: what was marked is marked again.
		this.tinted = false;
		this.drawMarks();
		this.invalidate();
	}

	/**
	 * Mark the board: `pieces` are drawn over it, and each hole in `holes`, by
	 * `holeKey`, takes the colour given. The board itself is not made again.
	 */
	setMarks(pieces: readonly Piece[], holes: ReadonlyMap<string, string>): void {
		this.marked = { pieces, holes };
		this.drawMarks();
		this.invalidate();
	}

	private drawMarks(): void {
		this.marks.clear();
		for (const thing of this.markOwned) thing.dispose();
		this.markOwned = [];
		const batches = new Map<string, Piece[]>();
		for (const piece of this.marked.pieces) {
			const key = this.batchKey(piece);
			if (key) batches.set(key, [...(batches.get(key) ?? []), piece]);
		}
		for (const [key, pieces] of batches) this.marks.add(this.batch(key, pieces, this.markOwned));

		const { holes } = this.marked;
		if (holes.size === 0 && !this.tinted) return;
		const colour = new Color();
		for (const { mesh, keys } of this.holeMeshes.values()) {
			keys.forEach((key, i) => mesh.setColorAt(i, colour.set(holes.get(key) ?? BOARD_COLOURS.hole)));
			if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
		}
		this.tinted = holes.size > 0;
	}

	/** Paint the named textures again: the font they are printed in has arrived. */
	repaint(): void {
		for (const [name, texture] of this.textures) {
			const paint = painterOf(name);
			if (!(texture instanceof CanvasTexture) || !paint) continue;
			texture.image = paint();
			texture.needsUpdate = true;
		}
		this.invalidate();
	}

	/** Ask for one frame, on the next animation frame. There is no loop: an idle board draws nothing. */
	invalidate(): void {
		if (this.queued || this.disposed) return;
		this.queued = requestAnimationFrame(() => {
			this.queued = 0;
			this.render();
		});
	}

	/** Draw a frame now. */
	render(): void {
		if (this.disposed) return;
		this.renderer.render(this.scene, this.camera);
		this.info.frames += 1;
		this.info.calls = this.renderer.info.render.calls;
		this.info.triangles = this.renderer.info.render.triangles;
		this.info.textures = this.renderer.info.memory.textures;
		this.onFrame?.(this.info);
	}

	/** Free everything and give the context back: a browser allows about sixteen. */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		cancelAnimationFrame(this.queued);
		this.clear();
		for (const geometry of this.geometries.values()) geometry.dispose();
		for (const material of this.materials.values()) material.dispose();
		for (const texture of this.textures.values()) texture.dispose();
		this.metal.dispose();
		this.rim.dispose();
		this.soft.dispose();
		this.renderer.dispose();
		this.renderer.forceContextLoss();
	}

	private clear(): void {
		this.content.clear();
		this.marks.clear();
		for (const thing of [...this.owned, ...this.markOwned]) thing.dispose();
		this.owned = [];
		this.markOwned = [];
		this.holeMeshes.clear();
	}

	/** The shared unit shape a piece is drawn with, by name; null for one with a shape of its own. */
	private shapeKey(piece: Piece): string | null {
		if (piece.shape === 'box') return 'box';
		if (piece.shape === 'cylinder') return `cylinder/${piece.geometry.sides}/${piece.geometry.open ? 'open' : 'closed'}`;
		if (piece.shape === 'sphere') return `${piece.geometry.dome ? 'dome' : 'ball'}/${piece.geometry.coarse ? 'coarse' : 'fine'}`;
		return null;
	}

	/** The instanced batch a piece goes in, or null for one drawn alone: one that moves, or has its own shape. */
	private batchKey(piece: Piece): string | null {
		const shape = this.shapeKey(piece);
		return shape && !piece.role ? `${shape}/${piece.material}` : null;
	}

	/** The shared shape of a box, a cylinder or a sphere, one unit in size. */
	private unit(piece: Piece): BufferGeometry {
		const key = this.shapeKey(piece);
		let geometry = key ? this.geometries.get(key) : undefined;
		if (geometry) return geometry;
		if (piece.shape === 'box') geometry = new BoxGeometry(1, 1, 1);
		else if (piece.shape === 'cylinder') {
			geometry = new CylinderGeometry(1, 1, 1, piece.geometry.sides, 1, piece.geometry.open ?? false);
		} else if (piece.shape === 'sphere') {
			const { sides, rings } = sphereDetail(piece.geometry);
			geometry = new SphereGeometry(1, sides, rings, 0, Math.PI * 2, 0, piece.geometry.dome ? Math.PI / 2 : Math.PI);
		}
		if (!key || !geometry) throw new Error(`no unit shape for a ${piece.shape}`);
		this.geometries.set(key, geometry);
		return geometry;
	}

	/** A piece's place, turn and size as the matrix of its unit shape. */
	private matrix(piece: Piece, into: Matrix4): Matrix4 {
		const scale = new Vector3(1, 1, 1);
		if (piece.shape === 'box') scale.set(...piece.geometry.size);
		else if (piece.shape === 'cylinder') scale.set(piece.geometry.radius, piece.geometry.height, piece.geometry.radius);
		else if (piece.shape === 'sphere') {
			const squash = piece.geometry.squash ?? [1, 1, 1];
			scale.set(squash[0], squash[1], squash[2]).multiplyScalar(piece.geometry.radius);
		}
		const turn = piece.at.quaternion ? new Quaternion(...piece.at.quaternion) : new Quaternion();
		return into.compose(new Vector3(...piece.at.position), turn, scale);
	}

	/** The material of a kind, shared; `colour` only for one drawn alone, which has no colour of its own to give. */
	private material(kind: Piece['material'], colour?: string, texture?: PieceTexture, tint?: string): Material {
		const key = `${kind}/${colour ?? ''}/${texture?.name ?? ''}/${tint ?? ''}`;
		let material = this.materials.get(key);
		if (material) return material;
		if (kind === 'metal') material = new MeshMatcapMaterial({ matcap: this.metal, color: colour ?? '#ffffff' });
		else if (kind === 'shadow') {
			material = new MeshBasicMaterial({
				color: '#000000',
				alphaMap: this.soft,
				opacity: SHADOW_STRENGTH,
				transparent: true,
				depthWrite: false
			});
		} else if (kind === 'mark') material = new MeshBasicMaterial({ color: colour ?? '#ffffff' });
		else if (texture) {
			// A marked face is its paint, a quarter of the way to the mark's colour.
			const over = tint ? mixColour('#ffffff', tint, TINT) : '#ffffff';
			material = new MeshLambertMaterial({ map: this.texture(texture.name), color: over });
		}
		else material = new MeshLambertMaterial({ color: colour ?? '#ffffff' });
		this.materials.set(key, material);
		return material;
	}

	private texture(name: string): Texture {
		let texture = this.textures.get(name);
		if (texture) return texture;
		const paint = painterOf(name);
		if (!paint) throw new Error(`no texture named ${name}`);
		texture = new CanvasTexture(paint());
		texture.colorSpace = SRGBColorSpace;
		texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
		this.textures.set(name, texture);
		return texture;
	}

	private batch(key: string, pieces: readonly Piece[], owned = this.owned): Object3D {
		const mesh = new InstancedMesh(this.unit(pieces[0]), this.material(pieces[0].material), pieces.length);
		const matrix = new Matrix4();
		const colour = new Color();
		pieces.forEach((piece, i) => {
			mesh.setMatrixAt(i, this.matrix(piece, matrix));
			mesh.setColorAt(i, colour.set(piece.colour));
		});
		mesh.name = key;
		owned.push(mesh);
		return mesh;
	}

	/** A piece drawn as a mesh of its own: a wire, an outline, a printed face, or one that will move. */
	private single(piece: Piece): Object3D {
		if (piece.shape === 'box' || piece.shape === 'cylinder' || piece.shape === 'sphere') {
			const mesh = new Mesh(this.unit(piece), this.material(piece.material, piece.colour));
			this.matrix(piece, mesh.matrix);
			mesh.matrixAutoUpdate = false;
			return mesh;
		}
		let geometry: BufferGeometry;
		if (piece.shape === 'tube') {
			const { path, radius, sides } = piece.geometry;
			geometry = new TubeGeometry(new Polyline(path), path.length - 1, radius, sides, false);
		} else if (piece.shape === 'extrude') {
			const { outline, depth } = piece.geometry;
			const shape = new Shape();
			outline.forEach((p, i) => (i === 0 ? shape.moveTo(p.x, p.y) : shape.lineTo(p.x, p.y)));
			geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: false });
			if (piece.geometry.texture) {
				// Each vertex takes the texture at its own place in the box around the outline, seen from above.
				const box = boundsOf(outline);
				const [left, top, right, bottom] = piece.geometry.texture.region;
				const position = geometry.getAttribute('position');
				const uv = geometry.getAttribute('uv');
				for (let i = 0; i < position.count; i++) {
					const u = (position.getX(i) - box.x) / box.w;
					const v = (position.getY(i) - box.y) / box.h;
					uv.setXY(i, left + u * (right - left), 1 - (top + v * (bottom - top)));
				}
			}
			// Raised along the shape's own z; turned so that is up, and the outline lies on the table.
			geometry.rotateX(Math.PI / 2).translate(0, depth, 0);
		} else {
			const { width, depth, texture } = piece.geometry;
			geometry = new PlaneGeometry(width, depth).rotateX(-Math.PI / 2);
			if (texture) {
				const [left, top, right, bottom] = texture.region;
				geometry.setAttribute(
					'uv',
					new BufferAttribute(new Float32Array([left, 1 - top, right, 1 - top, left, 1 - bottom, right, 1 - bottom]), 2)
				);
			}
		}
		this.owned.push(geometry);
		const texture = piece.shape === 'quad' || piece.shape === 'extrude' ? piece.geometry.texture : undefined;
		// A raised outline has its print on its faces and its own colour round its edge.
		const material =
			piece.shape === 'extrude' && texture
				? [this.material(piece.material, piece.colour, texture, piece.tint), this.material('plastic', piece.colour)]
				: this.material(piece.material, piece.colour, texture, piece.tint);
		const mesh = new Mesh(geometry, material);
		mesh.position.set(...piece.at.position);
		if (piece.at.quaternion) mesh.quaternion.set(...piece.at.quaternion);
		return mesh;
	}

	private holes(set: HoleSet): Object3D {
		let face = this.geometries.get('hole');
		if (!face) this.geometries.set('hole', (face = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)));
		let material = this.materials.get('hole');
		if (!material) this.materials.set('hole', (material = new MeshBasicMaterial({ map: this.rim })));
		const mesh = new InstancedMesh(face, material, set.points.length);
		const matrix = new Matrix4();
		const colour = new Color(BOARD_COLOURS.hole);
		const size = new Vector3(set.size, 1, set.size);
		const turn = new Quaternion();
		set.points.forEach((point, i) => {
			mesh.setMatrixAt(i, matrix.compose(new Vector3(...point), turn, size));
			mesh.setColorAt(i, colour);
		});
		mesh.name = `holes/${set.holder}`;
		this.owned.push(mesh);
		this.holeMeshes.set(set.holder, { mesh, keys: set.keys });
		return mesh;
	}
}
