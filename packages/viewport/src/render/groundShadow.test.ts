import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SOFT_BASIC_GROUND_SHADOW,
  createShadowCatcher,
  groundShadowMapType
} from './scene';

/**
 * The ground shadow on iOS and iPadOS (U13): WebKit's hardware depth
 * comparison read every PCF tap as occluded, so the shadow frustum's footprint
 * painted as one flat dark square under the part. Apple touch devices take a
 * BasicShadowMap and the catcher filters it in its own shader; desktop keeps
 * PCF with a shader that must not change at all.
 *
 * No GPU here, so the catcher's fragment shader is checked as source: three's
 * includes resolved and its preprocessor run for each shadow-map type the
 * renderer can choose.
 */

function resolveIncludes(source: string): string {
  return source.replace(/^[ \t]*#include +<([\w./]+)>/gm, (_, name: string) => {
    const chunk = (THREE.ShaderChunk as Record<string, string>)[name];
    if (chunk === undefined) throw new Error(`No shader chunk ${name}`);
    return resolveIncludes(chunk);
  });
}

/**
 * An `#if` condition once every name is a number: integers, parentheses,
 * `!`, comparisons, `&&` and `||`, which is all three's chunks use.
 */
function evaluateCondition(expression: string): number {
  const tokens = expression.match(/\d+|&&|\|\||[<>=!]=|[()!<>]/g) ?? [];
  if (tokens.join('') !== expression.replace(/\s+/g, ''))
    throw new Error(`Unsupported #if expression: ${expression}`);
  let at = 0;
  const unary = (): number => {
    const token = tokens[at++];
    if (token === '!') return unary() === 0 ? 1 : 0;
    if (token === '(') {
      const value = or();
      if (tokens[at++] !== ')') throw new Error(`Unbalanced: ${expression}`);
      return value;
    }
    if (token !== undefined && /^\d+$/.test(token)) return Number(token);
    throw new Error(`Unsupported #if expression: ${expression}`);
  };
  const compare = (): number => {
    const left = unary();
    const op = tokens[at];
    if (!op || !['<', '>', '<=', '>=', '==', '!='].includes(op)) return left;
    at += 1;
    const right = unary();
    const result =
      op === '<'
        ? left < right
        : op === '>'
          ? left > right
          : op === '<='
            ? left <= right
            : op === '>='
              ? left >= right
              : op === '=='
                ? left === right
                : left !== right;
    return result ? 1 : 0;
  };
  const and = (): number => {
    let value = compare();
    while (tokens[at] === '&&') {
      at += 1;
      const right = compare();
      value = value !== 0 && right !== 0 ? 1 : 0;
    }
    return value;
  };
  const or = (): number => {
    let value = and();
    while (tokens[at] === '||') {
      at += 1;
      const right = and();
      value = value !== 0 || right !== 0 ? 1 : 0;
    }
    return value;
  };
  const value = or();
  if (at !== tokens.length)
    throw new Error(`Unsupported #if expression: ${expression}`);
  return value;
}

/**
 * The GLSL preprocessor, as far as these chunks use it: conditionals over
 * `defined()` and integer comparisons, object-like `#define`/`#undef`, and
 * expansion of a macro whose value is a single identifier (the rename the
 * catcher uses). Function-like macros are left as written.
 */
function preprocess(source: string, initial: Record<string, string>): string {
  const defines = new Map(Object.entries(initial));
  const active: boolean[] = [];
  const taken: boolean[] = [];
  const live = () => active.every(Boolean);
  const evaluate = (expression: string) => {
    const substituted = expression
      .replace(/defined\s*\(\s*(\w+)\s*\)/g, (_, name: string) =>
        defines.has(name) ? '1' : '0'
      )
      .replace(/\b[A-Za-z_]\w*\b/g, (name) => defines.get(name) || '0');
    return evaluateCondition(substituted) !== 0;
  };
  const out: string[] = [];
  for (const line of source.split('\n')) {
    const directive = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
    if (directive) {
      const [, keyword, rest] = directive;
      const argument = (rest ?? '').replace(/\/\/.*$/, '').trim();
      if (keyword === 'if' || keyword === 'ifdef' || keyword === 'ifndef') {
        const value = !live()
          ? false
          : keyword === 'if'
            ? evaluate(argument)
            : defines.has(argument) === (keyword === 'ifdef');
        active.push(value);
        taken.push(value);
        continue;
      }
      if (keyword === 'elif') {
        const parentLive = active.slice(0, -1).every(Boolean);
        const value = parentLive && !taken.at(-1) && evaluate(argument);
        active[active.length - 1] = value;
        if (value) taken[taken.length - 1] = true;
        continue;
      }
      if (keyword === 'else') {
        const parentLive = active.slice(0, -1).every(Boolean);
        active[active.length - 1] = parentLive && !taken.at(-1);
        continue;
      }
      if (keyword === 'endif') {
        active.pop();
        taken.pop();
        continue;
      }
      if (!live()) continue;
      if (keyword === 'define') {
        const [, name, value = ''] = /^(\w+)(?:\s+(.*))?$/.exec(argument) ?? [];
        if (name && !argument.startsWith(`${name}(`))
          defines.set(name, value.trim());
        out.push(line);
        continue;
      }
      if (keyword === 'undef') {
        defines.delete(argument);
        out.push(line);
        continue;
      }
      out.push(line);
      continue;
    }
    if (!live()) continue;
    out.push(
      line.replace(/\b[A-Za-z_]\w*\b/g, (token) => {
        const value = defines.get(token);
        return value && /^[A-Za-z_]\w*$/.test(value) ? value : token;
      })
    );
  }
  expect(active).toEqual([]);
  // Blank lines carry nothing the compiler sees.
  return out.filter((line) => line.trim() !== '').join('\n');
}

const SHADOW_DEFINES = {
  USE_SHADOWMAP: '',
  NUM_DIR_LIGHT_SHADOWS: '1',
  NUM_SPOT_LIGHT_SHADOWS: '0',
  NUM_POINT_LIGHT_SHADOWS: '0',
  NUM_SUN_LIGHT_SHADOWS: '0',
  NUM_SPOT_LIGHT_COORDS: '0',
  NUM_SPOT_LIGHT_MAPS: '0'
};

/** The catcher's fragment shader as the GPU would compile it. */
function catcherFragment(type: 'PCF' | 'BASIC', patched: boolean): string {
  const shader = {
    vertexShader: THREE.ShaderLib.shadow.vertexShader,
    fragmentShader: THREE.ShaderLib.shadow.fragmentShader,
    uniforms: {},
    defines: {}
  };
  if (patched) {
    const material = createShadowCatcher().material as THREE.Material;
    material.onBeforeCompile(
      shader as THREE.WebGLProgramParametersWithUniforms,
      {} as THREE.WebGLRenderer
    );
  }
  return preprocess(resolveIncludes(shader.fragmentShader), {
    ...SHADOW_DEFINES,
    [`SHADOWMAP_TYPE_${type}`]: ''
  });
}

/** Every `getShadow` definition in a preprocessed shader, by first param. */
function getShadowDefinitions(source: string): string[] {
  return [...source.matchAll(/float\s+getShadow\s*\(\s*(\w+)/g)].map(
    (match) => match[1] ?? ''
  );
}

describe('groundShadowMapType', () => {
  it('keeps hardware PCF on desktop and avoids depth comparison on Apple touch', () => {
    expect(groundShadowMapType(false)).toBe(THREE.PCFShadowMap);
    expect(groundShadowMapType(true)).toBe(THREE.BasicShadowMap);
  });
});

describe('the shadow catcher under each shadow-map type', () => {
  it('compiles the desktop PCF shader exactly as three ships it', () => {
    expect(catcherFragment('PCF', true)).toBe(catcherFragment('PCF', false));
    expect(catcherFragment('PCF', true)).not.toContain('ozShadowTap');
  });

  it('replaces the single hard Basic tap with one soft filter and no compare sampler', () => {
    // Unpatched, Basic is three's single NEAREST tap: a hard-edged shadow.
    expect(getShadowDefinitions(catcherFragment('BASIC', false))).toEqual([
      'sampler2D'
    ]);

    const fragment = catcherFragment('BASIC', true);
    // Exactly one getShadow survives — the soft one — so the shadow mask's
    // call cannot reach three's hard version, which is renamed out of the way.
    expect(getShadowDefinitions(fragment)).toEqual(['sampler2D']);
    expect(fragment).toMatch(/float\s+ozHardShadow\s*\(\s*sampler2D/);
    expect(fragment).not.toContain('sampler2DShadow');

    const soft = fragment.indexOf('float getShadow(');
    expect(soft).toBeGreaterThan(fragment.indexOf('float ozHardShadow('));
    expect(soft).toBeGreaterThan(fragment.indexOf('float ozShadowTap('));
    const call = fragment.indexOf('getShadow( directionalShadowMap[');
    expect(call).toBeGreaterThan(soft);
    expect(fragment).toMatch(/opacity \* \( 1\.0 - getShadowMask\(\) \)/);
  });

  it('filters like hardware PCF: five Vogel-disk taps, each a bilinear four-texel comparison', () => {
    const glsl = SOFT_BASIC_GROUND_SHADOW.after;
    expect(glsl).toMatch(/for \( int i = 0; i < 5; i \+\+ \)/);
    expect(glsl).toContain('2.399963229728653');
    expect(glsl).toContain('lit * 0.2');
    expect(glsl.match(/ozShadowLit\( shadowMap, origin/g)).toHaveLength(4);
    expect(glsl).toContain(
      'mix( mix( a, b, weight.x ), mix( c, d, weight.x ), weight.y )'
    );
    // The same radius in texels the desktop sampler spreads its taps over.
    expect(glsl).toContain('shadowRadius / shadowMapSize.x');
    // Outside the shadow frustum the floor stays clear, as on desktop.
    expect(glsl).toMatch(/float shadow = 1\.0;[\s\S]*if \( frustumTest \)/);
  });

  it('fails loudly if three moves the chunk the filter hangs on', () => {
    const material = createShadowCatcher().material as THREE.Material;
    expect(() =>
      material.onBeforeCompile(
        {
          fragmentShader: 'void main() {}'
        } as THREE.WebGLProgramParametersWithUniforms,
        {} as THREE.WebGLRenderer
      )
    ).toThrow(/anchor missing/);
  });
});
