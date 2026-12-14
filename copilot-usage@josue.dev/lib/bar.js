// Barra de progreso dibujada con Cairo.
// Se pinta con el tamano real que tiene en cada repintado, asi no depende de medir
// el ancho antes de que el menu se haya mostrado (lo que dejaba el relleno a 0).

import St from 'gi://St';

const LEVEL_RGB = {
    warning: [0.965, 0.765, 0.267], // #f6c344
    critical: [1.0, 0.42, 0.369], //   #ff6b5e
};

function hexToRgb(hex) {
    const v = hex.replace('#', '');
    return [0, 2, 4].map(i => parseInt(v.slice(i, i + 2), 16) / 255);
}

export class ProgressBar {
    /**
     * @param {string} styleClass clase CSS (define la altura)
     * @param {string} normalColor color del relleno en nivel normal, en hex
     */
    constructor(styleClass, normalColor) {
        this._pct = 0;
        this._level = 'normal';
        this._normal = hexToRgb(normalColor);
        this.actor = new St.DrawingArea({style_class: styleClass, x_expand: true});
        this.actor.connect('repaint', area => this._paint(area));
    }

    set visible(v) {
        this.actor.visible = v;
    }

    /** pct en 0..100, level: normal | warning | critical */
    set(pct, level) {
        this._pct = Math.max(0, Math.min(100, Number(pct) || 0));
        this._level = level;
        this.actor.queue_repaint();
    }

    _paint(area) {
        const cr = area.get_context();
        try {
            const [w, h] = area.get_surface_size();
            if (w <= 0 || h <= 0)
                return;

            // Pista: color del texto del tema con poca opacidad, sirve en temas claros y oscuros.
            const fg = area.get_theme_node().get_foreground_color();
            cr.setSourceRGBA(fg.red / 255, fg.green / 255, fg.blue / 255, 0.18);
            this._roundedRect(cr, w, h);
            cr.fill();

            const fillW = (w * this._pct) / 100;
            if (fillW > 0) {
                const [r, g, b] = LEVEL_RGB[this._level] ?? this._normal;
                cr.setSourceRGBA(r, g, b, 1);
                this._roundedRect(cr, fillW, h);
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    }

    _roundedRect(cr, w, h) {
        const r = Math.min(h / 2, w / 2);
        cr.newSubPath();
        cr.arc(w - r, h / 2, r, -Math.PI / 2, Math.PI / 2);
        cr.arc(r, h / 2, r, Math.PI / 2, (3 * Math.PI) / 2);
        cr.closePath();
    }
}
