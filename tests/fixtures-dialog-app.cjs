'use strict';
// A stand-in agent for tests: two questions and a review, drawn and driven
// by the same keys as Claude Code's. Prints what was answered.
const pages = [
    { q: 'Which color should the chart use?', opts: ['Blue', 'Green', 'Type something else'] },
    { q: 'Which extras do you want?', opts: ['Legend', 'Grid', 'Title'], ticks: [false, false, false] },
    { opts: ['Submit answers', 'Cancel'] }
];
let page = 0, sel = 0, words = ''; const said = [];
const draw = () => {
    const p = pages[page], rule = '─'.repeat(60);
    const rows = [rule, '  Ask  Color   Extras   Submit', ''];
    if (p.q) rows.push('  ' + p.q); else rows.push('  Color:   ' + said[0], '  Extras:  ' + pages[1].opts.filter((_, i) => pages[1].ticks[i]).join(', '));
    rows.push('');
    p.opts.forEach((o, i) => rows.push(`  ${i === sel ? '❯' : ' '} ${i + 1}. ${p.ticks ? `[${p.ticks[i] ? '✔' : ' '}] ` : ''}${i === 2 && page === 0 && words ? words : o}`,
        ...(page === 0 && i < 2 ? ['       About ' + o.toLowerCase()] : [])));
    rows.push('', '  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel');
    process.stdout.write('\x1b[2J\x1b[H' + rows.join('\r\n'));
};
process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
    const k = d.toString(), p = pages[page];
    if (k === '\x03') process.exit(0);
    if (k === '\x1b[A') sel = Math.max(0, sel - 1);
    else if (k === '\x1b[B') sel = Math.min(p.opts.length - 1, sel + 1);
    else if (k === '\x1b[C') { page = Math.min(2, page + 1); sel = 0; }
    else if (k === ' ' && p.ticks) p.ticks[sel] = !p.ticks[sel];
    else if (k === '\r') {
        if (page === 2) { process.stdout.write('\x1b[2J\x1b[HANSWERED ' + said[0] + ' + ' + pages[1].opts.filter((_, i) => pages[1].ticks[i]).join(',') + '\r\n'); process.stdin.pause(); return; }
        if (page === 0) said[0] = sel === 2 ? words : p.opts[sel];
        page++; sel = 0;
    } else if (page === 0 && sel === 2 && k >= ' ') words += k;
    draw();
});
draw();
