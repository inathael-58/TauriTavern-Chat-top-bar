export function elName(el, includeClasses = true) {
    if (!el) return 'null';
    const cls = includeClasses && typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return `${el.tagName?.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}`;
}

/** Ancestors whose style makes position:fixed follow them instead of the screen, or that hide everything. */
export function fixedBreakers(el, getStyle, { includeHidden = true, includeClasses = true } = {}) {
    const out = [];
    for (let n = el?.parentElement; n; n = n.parentElement) {
        const cs = getStyle(n);
        const bad = ['transform', 'perspective', 'filter', 'backdropFilter', 'contain', 'willChange']
            .filter(k => cs[k] && !['none', 'normal', 'auto', ''].includes(cs[k]))
            .map(k => `${k}:${cs[k]}`);
        if (includeHidden && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) bad.push(`display:${cs.display} visibility:${cs.visibility} opacity:${cs.opacity}`);
        if (bad.length) out.push(`${elName(n, includeClasses)} {${bad.join('; ')}}`);
    }
    return out;
}
