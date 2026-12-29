/**
 * A 2D canvas for Node, as much of it as vegetation.js needs to paint its tree
 * cards (makeTreeAtlas): affine drawImage and fillRect with the transform, a
 * colour (#rgba, #rrggbb) or a linear gradient, source-over and source-atop,
 * createImageData and putImageData. Sampled at pixel centres, images
 * bilinearly, no smoothing of edges. Whatever else is called does nothing, so
 * a module that also strokes and arcs still runs.
 */

const IDENTITY = [1, 0, 0, 1, 0, 0];

/** '#rgba' or '#rrggbb' as [r, g, b, a], 0–255. */
const colourOf = (text) => {
    const digits = /^#([0-9a-f]+)$/i.exec(text)?.[1] ?? '000000';
    const parts = digits.length < 6 ? [...digits].map((d) => parseInt(d + d, 16)) : digits.match(/../g).map((d) => parseInt(d, 16));
    return parts.length < 4 ? [...parts, 255] : parts;
};

class Context {
    constructor(canvas) {
        this.canvas = canvas;
        this.state = { matrix: IDENTITY, globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '#000000' };
        this.stack = [];
    }

    /** Straight RGBA, 0–255, row by row from the top. */
    get pixels() {
        const { width, height } = this.canvas;
        if (this.store?.length !== width * height * 4) {
            this.store = new Float32Array(width * height * 4);
        }
        return this.store;
    }

    save() {
        this.stack.push({ ...this.state });
    }

    restore() {
        this.state = this.stack.pop() ?? this.state;
    }

    setTransform(...matrix) {
        this.state.matrix = matrix;
    }

    resetTransform() {
        this.state.matrix = IDENTITY;
    }

    createImageData(width, height) {
        return { data: new Uint8ClampedArray(width * height * 4), width, height };
    }

    createLinearGradient(x0, y0, x1, y1) {
        const stops = [];
        return { line: [x0, y0, x1, y1], stops, addColorStop: (at, colour) => stops.push([at, colourOf(colour)]) };
    }

    putImageData({ data, width, height }, left, top) {
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                for (let c = 0; c < 4; c++) {
                    this.pixels[((y + top) * this.canvas.width + x + left) * 4 + c] = data[(y * width + x) * 4 + c];
                }
            }
        }
    }

    fillRect(x, y, w, h) {
        const { fillStyle } = this.state;
        if (!fillStyle.stops) {
            const colour = colourOf(fillStyle);
            this.#paint(x, y, w, h, () => colour);
            return;
        }
        const { line: [x0, y0, x1, y1], stops: [[, from], [, to]] } = fillStyle;
        this.#paint(x, y, w, h, (u, v) => {
            const share = Math.min(1, Math.max(0, ((x + u * w - x0) * (x1 - x0) + (y + v * h - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2)));
            return from.map((value, k) => value + (to[k] - value) * share);
        });
    }

    drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh) {
        const source = image.getContext('2d').pixels;
        const texel = (x, y, c) => source[(Math.min(sy + sh - 1, Math.max(sy, y)) * image.width + Math.min(sx + sw - 1, Math.max(sx, x))) * 4 + c];
        this.#paint(dx, dy, dw, dh, (u, v) => {
            const [x, y] = [sx + u * sw - 0.5, sy + v * sh - 0.5];
            const [ix, iy, fx, fy] = [Math.floor(x), Math.floor(y), x - Math.floor(x), y - Math.floor(y)];
            const mix = (c) => (texel(ix, iy, c) * (1 - fx) + texel(ix + 1, iy, c) * fx) * (1 - fy) + (texel(ix, iy + 1, c) * (1 - fx) + texel(ix + 1, iy + 1, c) * fx) * fy;
            return [mix(0), mix(1), mix(2), mix(3)];
        });
    }

    /** Every pixel whose centre the transformed rectangle holds. */
    #paint(x, y, w, h, colourAt) {
        const { matrix: [a, b, c, d, e, f], globalAlpha, globalCompositeOperation } = this.state;
        const { width, height } = this.canvas;
        const pixels = this.pixels;
        const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => [a * px + c * py + e, b * px + d * py + f]);
        const determinant = a * d - b * c;
        const range = (axis, most) => [Math.max(0, Math.floor(Math.min(...corners.map((p) => p[axis])))), Math.min(most, Math.ceil(Math.max(...corners.map((p) => p[axis]))))];
        const [x0, x1] = range(0, width);
        const [y0, y1] = range(1, height);
        for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
                const [qx, qy] = [px + 0.5 - e, py + 0.5 - f];
                const u = ((d * qx - c * qy) / determinant - x) / w;
                const v = ((a * qy - b * qx) / determinant - y) / h;
                if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) {
                    continue;
                }
                const at = (py * width + px) * 4;
                const under = pixels[at + 3] / 255;
                const [r, g, blue, alpha] = colourAt(u, v);
                const over = (alpha / 255) * globalAlpha;
                const atop = globalCompositeOperation === 'source-atop';
                const out = atop ? under : over + under * (1 - over);
                if (out <= 0) {
                    continue;
                }
                [r, g, blue].forEach((value, k) => {
                    pixels[at + k] = atop ? value * over + pixels[at + k] * (1 - over) : (value * over + pixels[at + k] * under * (1 - over)) / out;
                });
                pixels[at + 3] = out * 255;
            }
        }
    }
}

const nothing = () => new Proxy(() => {}, { get: () => nothing(), apply: () => nothing() });

/** @returns {{createElement: () => object}} A `document` that makes such canvases */
export function affineDocument() {
    return {
        createElement: () => {
            const canvas = { width: 300, height: 150, style: {} };
            const context = new Proxy(new Context(canvas), {
                get(target, key) {
                    if (key in target.state) {
                        return target.state[key];
                    }
                    const value = target[key];
                    return typeof value === 'function' ? value.bind(target) : value ?? nothing();
                },
                set(target, key, value) {
                    target.state[key] = value;
                    return true;
                },
            });
            canvas.getContext = () => context;
            return canvas;
        },
    };
}
