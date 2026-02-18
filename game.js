/* =================================================================
 * FILE        : game.js
 * PURPOSE     : Demonstrate a Finite State Machine (FSM) for a
 *               "Boss" AI agent in a top-down 2D arena.
 * AUTHOR      : Lab Exam Submission
 * DATE        : February 2026
 *
 * FSM STATES
 * ----------
 *  1. STATE_HOVER    — Boss orbits the Player at a set distance.
 *  2. STATE_CHARGE   — Boss telegraphs (turns Orange), then dashes
 *                      at the Player's last known position.
 *  3. STATE_RECOVERY — Boss is exhausted (turns Green) for 2 s.
 *                      Player can hit it during this window.
 *
 * TRANSITION DIAGRAM
 * ------------------
 *   ┌─────────────┐  timer 3-5s  ┌──────────────┐
 *   │ STATE_HOVER  │ ──────────►  │ STATE_CHARGE  │
 *   └──────┬───────┘              └───────┬───────┘
 *          ▲                              │
 *          │   timer 2s                   │ dash complete
 *          │                              ▼
 *          │              ┌────────────────────┐
 *          └───────────── │  STATE_RECOVERY     │
 *                         └────────────────────┘
 *
 * ================================================================= */

// ──────────────────────────────────────────────
// 1. CONSTANTS & CONFIGURATION
// ──────────────────────────────────────────────
const CANVAS_W = 820;
const CANVAS_H = 560;
const PLAYER_SIZE = 28;
const BOSS_SIZE = 48;
const PLAYER_SPEED = 4.5;

// Boss behaviour tuning knobs — adjust these to change difficulty
const HOVER_DISTANCE = 200;   // px — ideal orbit radius
const HOVER_ORBIT_SPEED = 0.015; // radians/frame — orbit angular velocity
const HOVER_APPROACH_SPEED = 2.0;   // px/frame — closing/opening speed
const CHARGE_TELEGRAPH_MS = 500;   // ms — orange warning before dashing
const CHARGE_SPEED = 12;    // px/frame — dash speed
const CHARGE_INTERVAL_MIN = 3000;  // ms — minimum wait before next charge
const CHARGE_INTERVAL_MAX = 5000;  // ms — maximum wait before next charge
const RECOVERY_DURATION_MS = 2000;  // ms — exhausted window
const BOSS_MAX_HP = 5;

// ──────────────────────────────────────────────
// 2. GLOBAL VARIABLES
// ──────────────────────────────────────────────
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

let debugMode = true;

// ──────────────────────────────────────────────
// 3. INPUT HANDLER
// ──────────────────────────────────────────────
const keys = {};
window.addEventListener('keydown', e => { keys[e.key] = true; e.preventDefault(); });
window.addEventListener('keyup', e => { keys[e.key] = false; });

function toggleDebug() {
    debugMode = !debugMode;
    const btn = document.getElementById('btnDebug');
    btn.textContent = debugMode ? '🛠 Debug ON' : '🛠 Debug OFF';
    btn.classList.toggle('active', debugMode);
}

// ──────────────────────────────────────────────
// 4. VECTOR HELPER CLASS
//    — Provides basic 2D math used everywhere.
// ──────────────────────────────────────────────
class Vec2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
    copy() { return new Vec2(this.x, this.y); }
    add(v) { return new Vec2(this.x + v.x, this.y + v.y); }
    sub(v) { return new Vec2(this.x - v.x, this.y - v.y); }
    scale(n) { return new Vec2(this.x * n, this.y * n); }
    mag() { return Math.hypot(this.x, this.y); }
    norm() { const m = this.mag(); return m ? this.scale(1 / m) : new Vec2(); }
    dist(v) { return this.sub(v).mag(); }
    angle() { return Math.atan2(this.y, this.x); }
    static fromAngle(a) { return new Vec2(Math.cos(a), Math.sin(a)); }
}

// ──────────────────────────────────────────────
// 5. PLAYER CLASS
// ──────────────────────────────────────────────
class Player {
    constructor(x, y) {
        this.pos = new Vec2(x, y);
        this.size = PLAYER_SIZE;
    }

    update() {
        // Read input and build a movement vector
        let mx = 0, my = 0;
        if (keys['w'] || keys['W'] || keys['ArrowUp']) my = -1;
        if (keys['s'] || keys['S'] || keys['ArrowDown']) my = 1;
        if (keys['a'] || keys['A'] || keys['ArrowLeft']) mx = -1;
        if (keys['d'] || keys['D'] || keys['ArrowRight']) mx = 1;

        let move = new Vec2(mx, my);
        if (move.mag() > 0) move = move.norm().scale(PLAYER_SPEED);

        this.pos = this.pos.add(move);

        // Clamp to canvas bounds
        const half = this.size / 2;
        this.pos.x = Math.max(half, Math.min(CANVAS_W - half, this.pos.x));
        this.pos.y = Math.max(half, Math.min(CANVAS_H - half, this.pos.y));
    }

    render() {
        ctx.fillStyle = '#3498db';
        ctx.shadowColor = '#2980b9';
        ctx.shadowBlur = 12;
        ctx.fillRect(this.pos.x - this.size / 2, this.pos.y - this.size / 2, this.size, this.size);
        ctx.shadowBlur = 0;

        // Small inner highlight for polish
        ctx.fillStyle = 'rgba(255,255,255,0.15)';
        ctx.fillRect(this.pos.x - this.size / 2 + 4, this.pos.y - this.size / 2 + 4, this.size - 8, this.size / 2 - 4);

        // Label
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 10px Segoe UI';
        ctx.textAlign = 'center';
        ctx.fillText('PLAYER', this.pos.x, this.pos.y + this.size / 2 + 14);
    }
}

// ──────────────────────────────────────────────
// 6. FSM STATE ENUM
// ──────────────────────────────────────────────
const FSM = Object.freeze({
    HOVER: 'HOVER',
    CHARGE: 'CHARGE',
    RECOVERY: 'RECOVERY'
});

// ──────────────────────────────────────────────
// 7. BOSS AI CLASS — Contains the full FSM
// ──────────────────────────────────────────────
class Boss {
    constructor(x, y) {
        this.pos = new Vec2(x, y);
        this.size = BOSS_SIZE;
        this.hp = BOSS_MAX_HP;

        // --- FSM bookkeeping ---
        this.state = FSM.HOVER;          // current FSM state
        this.orbitAngle = 0;                   // angle for orbiting in HOVER
        this.chargeTimer = this.randomChargeInterval(); // ms until next charge
        this.telegraphing = false;               // true during the 0.5 s warning
        this.telegraphTimer = 0;
        this.dashTarget = null;                // Vec2 — snapshot of player pos
        this.dashVector = new Vec2();           // stored for debug drawing
        this.recoveryTimer = 0;
        this.hitCooldown = 0;                   // prevents multi-hit on same touch

        // Visual
        this.currentColor = '#e74c3c';
        this.damageFlash = 0;
    }

    /* ---------------------------------------------------------
     * randomChargeInterval()
     * Returns a random duration between CHARGE_INTERVAL_MIN
     * and CHARGE_INTERVAL_MAX. This makes the Boss feel less
     * predictable to the Player.
     * --------------------------------------------------------- */
    randomChargeInterval() {
        return CHARGE_INTERVAL_MIN + Math.random() * (CHARGE_INTERVAL_MAX - CHARGE_INTERVAL_MIN);
    }

    /* =========================================================
     * updateAI(player, dt)
     * ---------------------------------------------------------
     * THIS IS THE CORE FSM UPDATE FUNCTION.
     *
     * It runs every frame and is responsible for:
     *   1. Evaluating conditions for state transitions.
     *   2. Executing the behaviour of the current state.
     *
     * TRANSITION RULES:
     *   HOVER ──(timer expires)──► CHARGE (telegraph phase)
     *   CHARGE ──(dash complete)──► RECOVERY
     *   RECOVERY ──(timer expires)──► HOVER
     *
     * Parameters:
     *   player — reference to the Player object
     *   dt     — delta time in milliseconds since last frame
     * ========================================================= */
    updateAI(player, dt) {

        // Reduce hit cooldown every frame
        if (this.hitCooldown > 0) this.hitCooldown -= dt;
        if (this.damageFlash > 0) this.damageFlash -= dt;

        // =====================================================
        // STATE: HOVER
        // Behaviour — orbit the player at HOVER_DISTANCE.
        // Transition — after a random 3-5 s timer, start CHARGE.
        // =====================================================
        if (this.state === FSM.HOVER) {

            this.currentColor = '#e74c3c'; // Default red

            // --- Orbit Logic ---
            // Increase the angle each frame to create circular motion
            this.orbitAngle += HOVER_ORBIT_SPEED;

            // Compute the ideal position on the orbit circle
            const idealPos = player.pos.add(Vec2.fromAngle(this.orbitAngle).scale(HOVER_DISTANCE));

            // Smoothly steer towards the ideal position (lerp-like)
            const toIdeal = idealPos.sub(this.pos);
            if (toIdeal.mag() > 1) {
                // Move towards ideal position but cap speed so it feels smooth
                const step = toIdeal.norm().scale(Math.min(HOVER_APPROACH_SPEED, toIdeal.mag()));
                this.pos = this.pos.add(step);
            }

            // --- Charge Timer Countdown ---
            // Transition: If the accumulated time exceeds the random interval,
            // begin the telegraph (warning) phase of CHARGE.
            this.chargeTimer -= dt;
            if (this.chargeTimer <= 0) {
                // >> TRANSITION: HOVER → CHARGE (Telegraph Phase) <<
                // The Boss pauses and turns Orange to warn the Player.
                this.state = FSM.CHARGE;
                this.telegraphing = true;
                this.telegraphTimer = CHARGE_TELEGRAPH_MS;
                // Snapshot the player's current position as the dash target
                this.dashTarget = player.pos.copy();
                this.dashVector = this.dashTarget.sub(this.pos); // for debug line
            }
        }

        // =====================================================
        // STATE: CHARGE
        // Behaviour (Phase 1 — Telegraph):
        //   Freeze in place, turn Orange for 0.5 s.
        // Behaviour (Phase 2 — Dash):
        //   Rapidly move toward dashTarget.
        // Transition — when close enough to dashTarget → RECOVERY.
        // =====================================================
        else if (this.state === FSM.CHARGE) {

            if (this.telegraphing) {
                // --- Phase 1: Telegraph ---
                // Boss turns orange and stands still to give the
                // player a visual cue ("tell") that an attack is coming.
                this.currentColor = '#e67e22'; // Orange warning colour

                this.telegraphTimer -= dt;
                if (this.telegraphTimer <= 0) {
                    // Telegraph complete — begin the actual dash
                    this.telegraphing = false;
                    // Re-snapshot target so the dash aims at where
                    // the player is NOW (fairer for slower players)
                    this.dashTarget = player.pos.copy();
                    this.dashVector = this.dashTarget.sub(this.pos);
                }
            } else {
                // --- Phase 2: Dash ---
                // Move at high speed toward the locked-in dashTarget.
                this.currentColor = '#c0392b'; // Darker red during dash

                const toTarget = this.dashTarget.sub(this.pos);
                const distToTarget = toTarget.mag();

                if (distToTarget > 10) {
                    // Still dashing
                    const step = toTarget.norm().scale(CHARGE_SPEED);
                    this.pos = this.pos.add(step);
                } else {
                    // >> TRANSITION: CHARGE → RECOVERY <<
                    // The dash is complete; Boss becomes exhausted.
                    this.state = FSM.RECOVERY;
                    this.recoveryTimer = RECOVERY_DURATION_MS;
                }
            }
        }

        // =====================================================
        // STATE: RECOVERY
        // Behaviour — Boss sits still, turns Green ("Exhausted").
        //             Player can damage the Boss during this window.
        // Transition — after RECOVERY_DURATION_MS → back to HOVER.
        // =====================================================
        else if (this.state === FSM.RECOVERY) {

            this.currentColor = '#27ae60'; // Green = vulnerable

            this.recoveryTimer -= dt;

            // --- Player Hit Detection ---
            // If the Player is overlapping the Boss bounding box AND
            // the hit cooldown has expired, register a hit.
            if (this.hitCooldown <= 0 && this.isCollidingWith(player)) {
                this.hp -= 1;
                this.hitCooldown = 600;  // prevent multi-hit spam (ms)
                this.damageFlash = 200;  // flash white for feedback
                updateHUD(this);
            }

            // Transition: If recovery timer is up, go back to HOVER
            if (this.recoveryTimer <= 0) {
                // >> TRANSITION: RECOVERY → HOVER <<
                this.state = FSM.HOVER;
                this.chargeTimer = this.randomChargeInterval();
                this.orbitAngle = this.pos.sub(player.pos).angle(); // sync orbit angle
            }
        }

        // --- Keep Boss Inside Canvas Bounds ---
        const half = this.size / 2;
        this.pos.x = Math.max(half, Math.min(CANVAS_W - half, this.pos.x));
        this.pos.y = Math.max(half, Math.min(CANVAS_H - half, this.pos.y));
    }

    /* ---------------------------------------------------------
     * isCollidingWith(entity)
     * Simple Axis-Aligned Bounding Box (AABB) collision check.
     * Returns true if this Boss overlaps with the given entity.
     * --------------------------------------------------------- */
    isCollidingWith(entity) {
        const aLeft = this.pos.x - this.size / 2;
        const aRight = this.pos.x + this.size / 2;
        const aTop = this.pos.y - this.size / 2;
        const aBottom = this.pos.y + this.size / 2;

        const bLeft = entity.pos.x - entity.size / 2;
        const bRight = entity.pos.x + entity.size / 2;
        const bTop = entity.pos.y - entity.size / 2;
        const bBottom = entity.pos.y + entity.size / 2;

        return aRight > bLeft && aLeft < bRight && aBottom > bTop && aTop < bBottom;
    }

    // ──────────────────────────────────────────────
    // Rendering
    // ──────────────────────────────────────────────
    render() {
        const half = this.size / 2;

        // Body
        ctx.fillStyle = (this.damageFlash > 0) ? '#ffffff' : this.currentColor;
        ctx.shadowColor = this.currentColor;
        ctx.shadowBlur = 18;
        ctx.fillRect(this.pos.x - half, this.pos.y - half, this.size, this.size);
        ctx.shadowBlur = 0;

        // Inner Accent (makes it look less flat)
        ctx.fillStyle = 'rgba(0,0,0,0.2)';
        ctx.fillRect(this.pos.x - half + 5, this.pos.y - half + 5, this.size - 10, this.size - 10);

        // "Eye" indicators — two small white squares
        const eyeY = this.pos.y - 4;
        ctx.fillStyle = '#fff';
        ctx.fillRect(this.pos.x - 9, eyeY, 6, 6);
        ctx.fillRect(this.pos.x + 3, eyeY, 6, 6);

        // Pupil dots
        ctx.fillStyle = '#111';
        ctx.fillRect(this.pos.x - 7, eyeY + 2, 2, 2);
        ctx.fillRect(this.pos.x + 5, eyeY + 2, 2, 2);
    }

    // ──────────────────────────────────────────────
    // Debug Overlay Rendering
    //   — Draws FSM state info on top of the game
    //     when debug mode is active.
    // ──────────────────────────────────────────────
    renderDebug(player) {
        if (!debugMode) return;

        // --- 1. State Label above Boss ---
        const stateColors = {
            [FSM.HOVER]: '#3498db',
            [FSM.CHARGE]: '#e67e22',
            [FSM.RECOVERY]: '#2ecc71'
        };

        ctx.font = 'bold 13px Segoe UI';
        ctx.textAlign = 'center';

        // Drop shadow for readability
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fillText(`CURRENT STATE: ${this.state}`, this.pos.x + 1, this.pos.y - this.size / 2 - 19);
        ctx.fillStyle = stateColors[this.state] || '#fff';
        ctx.fillText(`CURRENT STATE: ${this.state}`, this.pos.x, this.pos.y - this.size / 2 - 20);

        // Timer info
        ctx.font = '11px Segoe UI';
        ctx.fillStyle = '#aaa';
        if (this.state === FSM.HOVER) {
            ctx.fillText(`Charge in: ${(this.chargeTimer / 1000).toFixed(1)}s`, this.pos.x, this.pos.y - this.size / 2 - 6);
        } else if (this.state === FSM.CHARGE && this.telegraphing) {
            ctx.fillText(`Telegraph: ${(this.telegraphTimer / 1000).toFixed(1)}s`, this.pos.x, this.pos.y - this.size / 2 - 6);
        } else if (this.state === FSM.RECOVERY) {
            ctx.fillText(`Recovery: ${(this.recoveryTimer / 1000).toFixed(1)}s`, this.pos.x, this.pos.y - this.size / 2 - 6);
        }

        // --- 2. Yellow Line: Boss → Player ---
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = '#f1c40f';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(this.pos.x, this.pos.y);
        ctx.lineTo(player.pos.x, player.pos.y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Distance label at midpoint
        const mid = this.pos.add(player.pos).scale(0.5);
        const dist = this.pos.dist(player.pos);
        ctx.font = '10px Segoe UI';
        ctx.fillStyle = '#f1c40f';
        ctx.fillText(`${dist.toFixed(0)}px`, mid.x, mid.y - 6);

        // --- 3. Wireframe Circle: Hover Distance ---
        ctx.strokeStyle = 'rgba(52, 152, 219, 0.4)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.arc(player.pos.x, player.pos.y, HOVER_DISTANCE, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // Label on the circle
        ctx.fillStyle = 'rgba(52, 152, 219, 0.6)';
        ctx.font = '9px Segoe UI';
        ctx.fillText(`Hover Radius: ${HOVER_DISTANCE}px`, player.pos.x, player.pos.y - HOVER_DISTANCE - 6);

        // --- 4. Red Dash Vector (during CHARGE) ---
        if (this.state === FSM.CHARGE && this.dashTarget) {
            ctx.strokeStyle = '#e74c3c';
            ctx.lineWidth = 2.5;
            ctx.setLineDash([8, 4]);
            ctx.beginPath();
            ctx.moveTo(this.pos.x, this.pos.y);
            ctx.lineTo(this.dashTarget.x, this.dashTarget.y);
            ctx.stroke();
            ctx.setLineDash([]);

            // Arrowhead at target
            ctx.fillStyle = '#e74c3c';
            ctx.beginPath();
            ctx.arc(this.dashTarget.x, this.dashTarget.y, 6, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#fff';
            ctx.font = '10px Segoe UI';
            ctx.fillText('DASH TARGET', this.dashTarget.x, this.dashTarget.y - 12);
        }

        // --- 5. FSM Diagram Overlay (top-right corner) ---
        this.drawFSMDiagram();
    }

    /* ---------------------------------------------------------
     * drawFSMDiagram()
     * Draws a small visual FSM state diagram in the corner of
     * the canvas, highlighting the currently active state.
     * Useful for lab report screenshots.
     * --------------------------------------------------------- */
    drawFSMDiagram() {
        const ox = CANVAS_W - 180; // origin x
        const oy = 14;             // origin y

        ctx.save();
        ctx.globalAlpha = 0.85;

        // Background panel
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        roundRect(ctx, ox - 8, oy - 4, 175, 100, 6);
        ctx.fill();

        ctx.font = 'bold 10px Segoe UI';
        ctx.textAlign = 'left';

        const states = [
            { name: 'HOVER', color: '#3498db', y: oy + 14 },
            { name: 'CHARGE', color: '#e67e22', y: oy + 38 },
            { name: 'RECOVERY', color: '#2ecc71', y: oy + 62 },
        ];

        const arrows = [
            { from: 0, to: 1, label: 'timer' },
            { from: 1, to: 2, label: 'dash done' },
            { from: 2, to: 0, label: '2 s wait' },
        ];

        // Draw state boxes
        for (let i = 0; i < states.length; i++) {
            const s = states[i];
            const active = this.state === s.name;

            ctx.fillStyle = active ? s.color : '#555';
            ctx.fillRect(ox, s.y, 70, 18);

            ctx.fillStyle = active ? '#fff' : '#999';
            ctx.fillText(s.name, ox + 6, s.y + 13);

            // Active indicator
            if (active) {
                ctx.strokeStyle = '#fff';
                ctx.lineWidth = 1.5;
                ctx.strokeRect(ox, s.y, 70, 18);
            }
        }

        // Draw arrows
        ctx.font = '8px Segoe UI';
        ctx.fillStyle = '#888';
        ctx.textAlign = 'left';
        for (const a of arrows) {
            const fromY = states[a.from].y + 9;
            const toY = states[a.to].y + 9;
            const ax = ox + 78;

            ctx.strokeStyle = '#666';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(ax, fromY);
            ctx.lineTo(ax + 20, fromY);
            ctx.lineTo(ax + 20, toY);
            ctx.lineTo(ax + 8, toY);
            ctx.stroke();

            // Arrowhead
            ctx.fillStyle = '#888';
            ctx.beginPath();
            ctx.moveTo(ax + 8, toY - 3);
            ctx.lineTo(ax, toY);
            ctx.lineTo(ax + 8, toY + 3);
            ctx.fill();

            // Label
            ctx.fillStyle = '#aaa';
            ctx.fillText(a.label, ax + 24, (fromY + toY) / 2 + 3);
        }

        ctx.restore();
    }
}

// ──────────────────────────────────────────────
// 8. UTILITY FUNCTIONS
// ──────────────────────────────────────────────

/* Rounded rectangle helper for canvas */
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

/* Update the HTML HUD elements */
function updateHUD(boss) {
    const pct = Math.max(0, boss.hp / BOSS_MAX_HP * 100);
    document.getElementById('hpBar').style.width = pct + '%';
    document.getElementById('hpText').textContent = `${Math.max(0, boss.hp)} / ${BOSS_MAX_HP}`;
    document.getElementById('hitsText').textContent = BOSS_MAX_HP - boss.hp;
}

/* Update the state text in the HUD */
function updateStateHUD(boss) {
    const el = document.getElementById('stateText');
    const colors = { HOVER: '#3498db', CHARGE: '#e67e22', RECOVERY: '#2ecc71' };
    el.textContent = boss.state;
    el.style.color = colors[boss.state] || '#fff';
}

// ──────────────────────────────────────────────
// 9. ARENA BACKGROUND RENDERING
// ──────────────────────────────────────────────
function drawArena() {
    // Base fill
    ctx.fillStyle = '#2c2c3a';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Subtle grid
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    const step = 40;
    for (let x = 0; x <= CANVAS_W; x += step) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, CANVAS_H); ctx.stroke();
    }
    for (let y = 0; y <= CANVAS_H; y += step) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(CANVAS_W, y); ctx.stroke();
    }

    // Border accent lines (arena walls feel)
    ctx.strokeStyle = 'rgba(231, 76, 60, 0.15)';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, CANVAS_W - 8, CANVAS_H - 8);
    ctx.strokeStyle = 'rgba(231, 76, 60, 0.05)';
    ctx.lineWidth = 1;
    ctx.strokeRect(12, 12, CANVAS_W - 24, CANVAS_H - 24);
}

// ──────────────────────────────────────────────
// 10. PARTICLE SYSTEM (Juice / Polish)
//     — Small particles on boss hit for feedback.
// ──────────────────────────────────────────────
const particles = [];

function spawnHitParticles(x, y) {
    for (let i = 0; i < 12; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 1 + Math.random() * 4;
        particles.push({
            x, y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            life: 400 + Math.random() * 300,
            maxLife: 700,
            size: 2 + Math.random() * 3,
            color: ['#2ecc71', '#f1c40f', '#fff'][Math.floor(Math.random() * 3)]
        });
    }
}

function updateAndDrawParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.96;
        p.vy *= 0.96;
        p.life -= dt;

        if (p.life <= 0) {
            particles.splice(i, 1);
            continue;
        }

        ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;
}

// ──────────────────────────────────────────────
// 11. GAME OVER / VICTORY STATE
// ──────────────────────────────────────────────
let gameOver = false;

function drawVictory() {
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#2ecc71';
    ctx.font = 'bold 48px Segoe UI';
    ctx.fillText('BOSS DEFEATED!', CANVAS_W / 2, CANVAS_H / 2 - 20);

    ctx.fillStyle = '#aaa';
    ctx.font = '16px Segoe UI';
    ctx.fillText('FSM Demonstration Complete — Refresh to Restart', CANVAS_W / 2, CANVAS_H / 2 + 20);
}

// ──────────────────────────────────────────────
// 12. INITIALIZATION & MAIN LOOP
// ──────────────────────────────────────────────
const player = new Player(CANVAS_W / 2, CANVAS_H / 2);
const boss = new Boss(CANVAS_W / 2 + 200, CANVAS_H / 2);

let lastTime = performance.now();
let prevBossHP = boss.hp;

function gameLoop(now) {
    const dt = now - lastTime;
    lastTime = now;

    if (gameOver) {
        drawArena();
        drawVictory();
        requestAnimationFrame(gameLoop);
        return;
    }

    // --- Update Phase ---
    player.update();
    boss.updateAI(player, dt);
    updateStateHUD(boss);

    // Check for hit particles
    if (boss.hp < prevBossHP) {
        spawnHitParticles(boss.pos.x, boss.pos.y);
        prevBossHP = boss.hp;
    }

    // Check for victory
    if (boss.hp <= 0) {
        gameOver = true;
        updateHUD(boss);
    }

    // --- Render Phase ---
    drawArena();
    updateAndDrawParticles(dt);
    player.render();
    boss.render();
    boss.renderDebug(player);

    requestAnimationFrame(gameLoop);
}

// Kick off
requestAnimationFrame(gameLoop);
