/**
 * Clipper2 with areas in and out. What it works on lives on the WebAssembly heap and has to be freed by
 * hand; everything made here is freed together by `free()`, once a piece of work is done.
 */
import type { MainModule, PathsD } from 'clipper2-wasm/dist/clipper2z';
import { type Area, Areas, NOTHING } from './area.ts';

/** An area on the WebAssembly heap. */
export type Raw = PathsD;

/** Clipper calculates in whole ten-thousandths of a millimetre. */
const DIGITS = 4;
const MITER = 3;

export class Clip {
  readonly areas = new Areas();
  private made: Raw[] = [];
  private sent = new Map<number, Raw>();
  private buffer = new Float64Array(3072);
  private c: MainModule;

  constructor(c: MainModule) {
    this.c = c;
  }

  free() {
    for (const p of this.made) p.delete();
    this.made = [];
    this.sent.clear();
  }

  private keep(p: Raw): Raw {
    this.made.push(p);
    return p;
  }

  /** Puts outlines onto the heap as they are, crossing or not. */
  send(paths: readonly Float64Array[]): Raw {
    const { c } = this;
    const out = this.keep(new c.PathsD());
    for (const p of paths) this.push(out, p);
    return out;
  }

  private push(to: Raw, p: Float64Array) {
    const n = p.length / 2;
    if (this.buffer.length < n * 3) this.buffer = new Float64Array(n * 6);
    const b = this.buffer;
    for (let i = 0; i < n; i++) {
      b[i * 3] = p[i * 2];
      b[i * 3 + 1] = p[i * 2 + 1];
    }
    const path = new this.c.PathD();
    path.assign(b.subarray(0, n * 3));
    to.push_back(path);
    path.delete();
  }

  raw(area: Area): Raw {
    let p = this.sent.get(area.id);
    if (!p) {
      p = this.send(area.paths);
      this.sent.set(area.id, p);
    }
    return p;
  }

  /** Reads an area back; asked for later, it needn't be sent again. */
  area(p: Raw): Area {
    const count = p.size();
    if (!count) return NOTHING;
    const paths: Float64Array[] = [];
    for (let k = 0; k < count; k++) {
      const path = p.get(k);
      const v = path.view();
      const n = v.length / 3;
      const out = new Float64Array(n * 2);
      for (let i = 0; i < n; i++) {
        out[i * 2] = v[i * 3];
        out[i * 2 + 1] = v[i * 3 + 1];
      }
      path.delete();
      paths.push(out);
    }
    const area = this.areas.of(paths);
    if (!this.sent.has(area.id)) this.sent.set(area.id, p);
    return area;
  }

  /** Cuts an area into triangles: three xy pairs for each of them, none if it can't be done. */
  triangles(p: Raw): Float64Array {
    const { result, solution } = this.c.TriangulateD(p, DIGITS, true);
    this.keep(solution);
    if (result !== this.c.TriangulateResult.Success) return new Float64Array();
    const count = solution.size();
    const out = new Float64Array(count * 6);
    for (let k = 0; k < count; k++) {
      const path = solution.get(k);
      const v = path.view();
      for (let i = 0; i < 3; i++) {
        out[k * 6 + i * 2] = v[i * 3];
        out[k * 6 + i * 2 + 1] = v[i * 3 + 1];
      }
      path.delete();
    }
    return out;
  }

  empty(p: Raw): boolean {
    return p.size() === 0;
  }

  /** Grows (or shrinks) an area, with sharp corners unless asked for round ones. */
  offset(p: Raw, by: number, round = false): Raw {
    if (Math.abs(by) < 1e-5 || !p.size()) return p;
    const { JoinType, EndType } = this.c;
    return this.keep(
      this.c.InflatePathsD(
        p,
        by,
        round ? JoinType.Round : JoinType.Miter,
        EndType.Polygon,
        MITER,
        DIGITS,
        round ? 0.01 : 0,
      ),
    );
  }

  /** Drops everything narrower than twice `r`. */
  open(p: Raw, r: number): Raw {
    return this.offset(this.offset(p, -r), r);
  }

  /** Fills gaps narrower than twice `r`. */
  close(p: Raw, r: number): Raw {
    return this.offset(this.offset(p, r), -r);
  }

  /** Makes clean areas of outlines that may cross, and drops points that hardly bend them. */
  clean(p: Raw, tolerance: number, evenOdd = false): Raw {
    const { c } = this;
    if (!p.size()) return p;
    const light = tolerance > 0 ? this.keep(c.SimplifyPathsD(p, tolerance, true)) : p;
    return this.keep(
      c.UnionSelfD(light, evenOdd ? c.FillRule.EvenOdd : c.FillRule.NonZero, DIGITS),
    );
  }

  union(...list: Raw[]): Raw {
    const some = list.filter((p) => p.size());
    if (some.length < 2) return some[0] ?? list[0] ?? this.send([]);
    if (some.length === 2)
      return this.keep(this.c.UnionD(some[0], some[1], this.c.FillRule.NonZero, DIGITS));
    return this.run(some, this.c.FillRule.NonZero);
  }

  minus(a: Raw, b: Raw): Raw {
    if (!a.size() || !b.size()) return a;
    return this.keep(this.c.DifferenceD(a, b, this.c.FillRule.NonZero, DIGITS));
  }

  and(a: Raw, b: Raw): Raw {
    if (!a.size()) return a;
    if (!b.size()) return b;
    return this.keep(this.c.IntersectD(a, b, this.c.FillRule.NonZero, DIGITS));
  }

  /**
   * What all areas have in common, in a single pass: each area counts one up inside, and a frame around
   * everything counts all but one down, so only what lies in every area stays above zero.
   */
  all(list: Raw[], frame: readonly [number, number, number, number]): Raw {
    if (list.length < 3) return list.length === 2 ? this.and(list[0], list[1]) : list[0];
    const empty = list.find((p) => !p.size());
    if (empty) return empty;
    const [x0, y0, x1, y1] = frame;
    const back = Float64Array.of(x0, y0, x0, y1, x1, y1, x1, y0);
    const frames = this.keep(new this.c.PathsD());
    for (let i = 1; i < list.length; i++) this.push(frames, back);
    return this.run([...list, frames], this.c.FillRule.Positive);
  }

  private run(list: Raw[], rule: MainModule['FillRule'][keyof MainModule['FillRule']]): Raw {
    const clipper = new this.c.ClipperD(DIGITS);
    for (const p of list) clipper.AddSubject(p);
    const out = this.keep(new this.c.PathsD());
    clipper.ExecutePath(this.c.ClipType.Union, rule, out);
    clipper.delete();
    return out;
  }
}
