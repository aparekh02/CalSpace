import { test } from '@playwright/test';

test.use({
  video: { mode: 'on', size: { width: 1280, height: 720 } },
  viewport: { width: 1280, height: 720 }
});

test('CalSpace - 2D Landing Demo', async ({ page }) => {
  await page.goto('http://localhost:5173');
  await page.waitForSelector('[data-testid="simulation-canvas"]');

  console.log('=== CalSpace - 2D LANDING SIMULATION ===\n');
  console.log('Control Variables:');
  console.log('  1. THRUST (0-100%) - Engine power');
  console.log('  2. THRUST DIRECTION (-30° to +30°) - Thrust vector angle');
  console.log('  3. FUEL (0-100%) - Consumable resource\n');

  // Reset any previous memory for clean demo
  await page.click('[data-testid="reset-memory"]');
  await page.waitForTimeout(300);

  // Enable AI mode
  await page.click('[data-testid="ai-toggle"]');
  console.log('AI Agent activated - learning mode enabled\n');

  // Start simulation
  await page.click('[data-testid="start-button"]');

  // Run 5 landing attempts
  for (let attempt = 1; attempt <= 5; attempt++) {
    console.log(`--- Landing Attempt ${attempt} ---`);

    // Wait for landing/crash (max 20 seconds per attempt)
    let result = 'flying';
    for (let i = 0; i < 200; i++) {
      await page.waitForTimeout(100);
      result = await page.evaluate(() => window.gameState);
      if (result === 'landed' || result === 'crashed') break;
    }

    // Get state
    const state = await page.evaluate(() => ({
      gameState: window.gameState,
      rocket: window.rocketState,
      stats: window.agentStats
    }));

    const emoji = state.gameState === 'landed' ? '✓' : '✗';
    console.log(`${emoji} Result: ${state.gameState.toUpperCase()}`);
    console.log(`  Velocity: ${state.rocket.velocityY.toFixed(2)} m/s`);
    console.log(`  Fuel left: ${state.rocket.fuel.toFixed(1)}%`);
    console.log(`  Success rate: ${state.stats.successRate}%\n`);

    if (attempt < 5) {
      // Wait for auto-reset
      await page.waitForTimeout(1000);
      try {
        for (let i = 0; i < 30; i++) {
          const s = await page.evaluate(() => window.gameState);
          if (s === 'flying') break;
          await page.waitForTimeout(150);
        }
      } catch (e) {
        console.log('Reset timeout, continuing...');
      }
    }
  }

  // Final stats
  const final = await page.evaluate(() => window.agentStats);
  console.log('=== FINAL RESULTS ===');
  console.log(`Total Attempts: ${final.totalAttempts}`);
  console.log(`Success Rate: ${final.successRate}%`);
  console.log(`Best Landing: ${final.bestVelocity} m/s`);

  await page.screenshot({ path: 'test-results/ai-landing-final.png' });
  await page.waitForTimeout(2000);

  console.log('\nVideo saved to test-results/');
});
