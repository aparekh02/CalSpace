import { test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

const AI_CONTROL_PATH = path.join(process.cwd(), 'public', 'ai-control.json');
const DB_PATH = path.join(process.cwd(), 'flight_memory.db');

// Initialize SQLite database
function initDatabase() {
  const db = new Database(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS flights (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT,
      result TEXT,
      final_velocity REAL,
      final_x REAL,
      target_x REAL,
      on_pad INTEGER,
      fuel_remaining REAL,
      wind REAL,
      weather TEXT
    );
    CREATE TABLE IF NOT EXISTS actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      flight_id INTEGER,
      frame INTEGER,
      altitude REAL,
      velocity_y REAL,
      velocity_x REAL,
      x REAL,
      thrust REAL,
      tilt REAL,
      FOREIGN KEY (flight_id) REFERENCES flights(id)
    );
  `);
  return db;
}

const db = initDatabase();

function recordFlight(result, state, onPad, wind, weather) {
  const stmt = db.prepare(`
    INSERT INTO flights (timestamp, result, final_velocity, final_x, target_x, on_pad, fuel_remaining, wind, weather)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(
    new Date().toISOString(),
    result,
    state.velocityY,
    state.x,
    320,
    onPad ? 1 : 0,
    state.fuel,
    wind,
    weather
  );
  return info.lastInsertRowid;
}

function getFlightStats() {
  const total = db.prepare('SELECT COUNT(*) as count FROM flights').get();
  const landed = db.prepare("SELECT COUNT(*) as count FROM flights WHERE result = 'landed'").get();
  const best = db.prepare("SELECT MIN(ABS(final_velocity)) as vel FROM flights WHERE result = 'landed'").get();
  return {
    total: total.count,
    landed: landed.count,
    successRate: total.count > 0 ? ((landed.count / total.count) * 100).toFixed(1) : 0,
    bestVelocity: best.vel?.toFixed(2) || 'N/A'
  };
}

test.use({
  video: { mode: 'on', size: { width: 1280, height: 720 } },
  viewport: { width: 1280, height: 720 }
});

// Track how long we've been hovering
let hoverFrames = 0;

// Claude's decision
// RULES:
// 1. If going UP, thrust = 0 (let gravity work)
// 2. Only thrust when FALLING
// 3. Tilt toward landing pad (X=320), compensate for wind
// 4. If stuck hovering too long, cut thrust to fall
function claudeDecide(state) {
  const { altitude, velocityY, velocityX, x, wind } = state;

  const TARGET_X = 320;
  const distToTarget = TARGET_X - (x ?? 100); // positive = pad is RIGHT, negative = pad is LEFT
  const isFalling = velocityY > 0;
  const fallSpeed = isFalling ? velocityY : 0;
  const isHovering = Math.abs(velocityY) < 0.5;

  // Track hovering - if stuck too long, need to fall
  if (isHovering) {
    hoverFrames++;
  } else {
    hoverFrames = 0;
  }

  // TILT LOGIC: Which way to tilt to reach the pad?
  // If pad is RIGHT (distToTarget > 0), tilt RIGHT (positive)
  // If pad is LEFT (distToTarget < 0), tilt LEFT (negative)
  // Also compensate for wind pushing us
  let tilt = 0;

  // Base tilt toward target
  const needsRight = distToTarget > 0;
  const needsLeft = distToTarget < 0;
  const distAbs = Math.abs(distToTarget);

  // Stronger tilt when farther from target
  if (distAbs > 100) {
    tilt = needsRight ? 0.5 : -0.5;
  } else if (distAbs > 50) {
    tilt = needsRight ? 0.35 : -0.35;
  } else if (distAbs > 20) {
    tilt = needsRight ? 0.2 : -0.2;
  } else {
    tilt = distToTarget * 0.01; // Fine control near target
  }

  // Wind compensation: if wind pushes right, tilt left to counter (and vice versa)
  const windEffect = (wind ?? 0);
  tilt -= windEffect * 0.3;

  // Velocity damping: if moving too fast horizontally, counter it
  tilt -= velocityX * 0.4;

  // Limit tilt based on altitude (more aggressive high up, gentle near ground)
  const maxTilt = altitude > 150 ? 0.6 : (altitude > 80 ? 0.45 : (altitude > 30 ? 0.3 : 0.15));
  tilt = Math.max(-maxTilt, Math.min(maxTilt, tilt));

  // THRUST LOGIC
  let thrust = 0;
  let thrustOn = false;

  // RULE: If going UP, NO THRUST - let gravity bring it down
  if (!isFalling) {
    thrust = 0;
    thrustOn = false;
  }
  // RULE: If stuck hovering too long (>30 frames), cut thrust to start falling
  else if (hoverFrames > 30) {
    thrust = 0;
    thrustOn = false;
  }
  // Only thrust when FALLING
  else {
    // IMPORTANT: If far from target and tilted, KEEP THRUST ON to push horizontally
    const needsHorizontalPush = distAbs > 50 && altitude > 50;

    // High altitude - thrust to slow fall AND push toward target
    if (altitude > 200) {
      if (fallSpeed > 5) {
        thrust = 0.4;
        thrustOn = true;
      } else if (fallSpeed > 3 || needsHorizontalPush) {
        thrust = 0.25;
        thrustOn = true;
      }
    }
    // Mid altitude - control descent, push toward target
    else if (altitude > 80) {
      if (fallSpeed > 4) {
        thrust = 0.5;
        thrustOn = true;
      } else if (fallSpeed > 2 || needsHorizontalPush) {
        thrust = 0.35;
        thrustOn = true;
      } else if (fallSpeed > 1) {
        thrust = 0.2;
        thrustOn = true;
      }
    }
    // Low altitude - control descent carefully
    else if (altitude > 30) {
      if (fallSpeed > 3) {
        thrust = 0.55;
        thrustOn = true;
      } else if (fallSpeed > 1.5 || (distAbs > 30 && fallSpeed > 0.5)) {
        thrust = 0.35;
        thrustOn = true;
      } else if (fallSpeed > 0.8) {
        thrust = 0.2;
        thrustOn = true;
      }
    }
    // Landing zone - be careful but still correct position
    else {
      if (fallSpeed > 2.5) {
        thrust = 0.45;
        thrustOn = true;
      } else if (fallSpeed > 1.5 || (distAbs > 20 && fallSpeed > 0.5)) {
        thrust = 0.25;
        thrustOn = true;
      } else {
        // Slow enough - let it land
        thrust = 0;
        thrustOn = false;
      }
    }
  }

  // Final safety: very close to ground AND close to target = cut thrust to land
  if (altitude < 20 && fallSpeed < 2 && distAbs < 30) {
    thrust = 0;
    thrustOn = false;
  }

  return { thrust, thrustOn, tilt };
}

// Write controls to JSON file
function writeControls(controls) {
  const data = {
    ...controls,
    _timestamp: Date.now(),
    _source: 'Claude AI Pilot'
  };
  fs.writeFileSync(AI_CONTROL_PATH, JSON.stringify(data, null, 2));
}

test('Claude Pilots the Rocket', async ({ page }) => {
  console.log('=== CLAUDE AI ROCKET PILOT ===\n');
  console.log('CONTINUOUS THRUST + TILT CONTROL\n');

  // Reset controls
  writeControls({ thrust: 0, thrustOn: false, tilt: 0 });

  await page.goto('http://localhost:5174');
  await page.waitForSelector('canvas');

  // Set fixed wind for reproducible test
  await page.evaluate(() => window.SET_WEATHER('wind_right', 0.6));
  console.log('Simulation loaded - Wind: 0.6 (right)\n');

  // Start simulation
  await page.click('button:has-text("Start")');
  await page.waitForTimeout(300);
  console.log('Flight started!\n');

  let landed = false;
  let frameCount = 0;

  // No frame limit - run until landing or crash
  while (!landed) {
    frameCount++;

    // Read current state from the page
    const state = await page.evaluate(() => window.ROCKET_STATE);

    if (!state) {
      await page.waitForTimeout(50);
      continue;
    }

    // Check if flight ended
    if (state.gameState === 'landed' || state.gameState === 'crashed') {
      console.log(`\n=== FLIGHT ENDED: ${state.gameState.toUpperCase()} ===`);
      console.log(`Final velocity: ${state.velocityY} m/s`);
      console.log(`Final X: ${state.x} (target: 320)`);
      console.log(`Fuel remaining: ${state.fuel}%`);

      // Record to database
      recordFlight(state.gameState, state, state.x >= 295 && state.x <= 345, state.wind, state.weather);
      const stats = getFlightStats();
      console.log(`\nDB Stats: ${stats.landed}/${stats.total} landings (${stats.successRate}%)`);

      landed = true;
      break;
    }

    // Make my decision
    const controls = claudeDecide({
      altitude: state.altitude,
      velocityY: state.velocityY,
      velocityX: state.velocityX,
      x: state.x,
      wind: state.wind ?? 0
    });

    // Write controls to file
    writeControls(controls);

    // Log every 15 frames
    if (frameCount % 15 === 0) {
      console.log(`[${frameCount}] Alt:${state.altitude?.toFixed(0)}m Vel:${state.velocityY?.toFixed(1)} X:${state.x?.toFixed(0)} Dist:${(320-state.x)?.toFixed(0)}`);
      console.log(`  -> Thrust:${controls.thrustOn ? 'ON' : 'OFF'}(${controls.thrust.toFixed(2)}) Tilt:${controls.tilt.toFixed(2)}`);
    }

    await page.waitForTimeout(50);
  }

  // Take screenshot
  await page.screenshot({ path: 'test-results/claude-landing.png' });
  await page.waitForTimeout(2000);

  console.log('\nVideo saved to test-results/');
});

test('Claude Multi-Attempt Training', async ({ page }) => {
  console.log('=== CLAUDE TRAINING SESSION ===\n');

  const results = [];
  const attempts = 5;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    console.log(`\n--- Attempt ${attempt}/${attempts} ---`);

    // Reset controls
    writeControls({ thrust: 0, thrustOn: false, tilt: 0 });

    await page.goto('http://localhost:5174');
    await page.waitForSelector('canvas');
    await page.click('button:has-text("Start")');
    await page.waitForTimeout(200);

    let frameCount = 0;
    let result = null;

    while (!result) {
      frameCount++;

      const state = await page.evaluate(() => window.ROCKET_STATE);
      if (!state) {
        await page.waitForTimeout(50);
        continue;
      }

      if (state.gameState === 'landed' || state.gameState === 'crashed') {
        result = {
          attempt,
          result: state.gameState,
          velocity: state.velocityY,
          x: state.x,
          fuel: state.fuel
        };
        results.push(result);

        // Record to database
        recordFlight(state.gameState, state, state.x >= 295 && state.x <= 345, state.wind, state.weather);

        const emoji = state.gameState === 'landed' ? '.' : '.';
        console.log(`${emoji} ${state.gameState.toUpperCase()} - Vel: ${state.velocityY?.toFixed(1)} m/s, X: ${state.x?.toFixed(0)}, Fuel: ${state.fuel?.toFixed(0)}%`);
        break;
      }

      const controls = claudeDecide({
        altitude: state.altitude,
        velocityY: state.velocityY,
        velocityX: state.velocityX,
        x: state.x,
        wind: state.wind ?? 0
      });

      writeControls(controls);
      await page.waitForTimeout(50);
    }

    await page.waitForTimeout(500);
  }

  // Summary
  const successes = results.filter(r => r.result === 'landed').length;
  console.log('\n=== TRAINING RESULTS ===');
  console.log(`Success Rate: ${successes}/${attempts} (${(successes/attempts*100).toFixed(0)}%)`);

  if (successes > 0) {
    const bestLanding = results
      .filter(r => r.result === 'landed')
      .sort((a, b) => Math.abs(a.velocity) - Math.abs(b.velocity))[0];
    console.log(`Best Landing: ${bestLanding.velocity?.toFixed(1)} m/s`);
  }

  const stats = getFlightStats();
  console.log(`\nTotal DB Stats: ${stats.landed}/${stats.total} landings (${stats.successRate}%)`);
  console.log(`Best ever velocity: ${stats.bestVelocity} m/s`);

  await page.screenshot({ path: 'test-results/claude-training.png' });
  await page.waitForTimeout(1000);
});
