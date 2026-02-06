import { test, expect } from '@playwright/test';

// Configure video recording
test.use({
  video: {
    mode: 'on',
    size: { width: 1280, height: 720 }
  },
  viewport: { width: 1280, height: 720 }
});

test('AI Rocket Landing Simulation with Odyssey', async ({ page }) => {
  // Navigate to the rocket simulator
  await page.goto('http://localhost:5173');

  // Wait for canvas to be ready
  await page.waitForSelector('[data-testid="simulation-canvas"]');
  console.log('Simulator loaded');

  // Step 1: Connect to Odyssey AI and prompt the landing scenario
  console.log('Setting up CalSpace - 2D landing scene...');

  // Simulate Odyssey AI scene setup via the exposed client
  await page.evaluate(async () => {
    // The Odyssey client is available globally
    if (window.Odyssey) {
      console.log('Odyssey client available');
    }

    // Log the MCP control interface
    console.log('MCP Controls available:', Object.keys(window.mcpControl || {}));
  });

  // Display initial state
  const initialState = await page.evaluate(() => window.mcpControl?.getState());
  console.log('Initial rocket state:', initialState);

  // Step 2: Start the simulation
  console.log('Starting rocket landing simulation...');
  await page.click('[data-testid="start-button"]');
  await page.waitForTimeout(500);

  // Step 3: Enable AI mode for autonomous landing
  console.log('Enabling AI pilot mode...');
  await page.click('[data-testid="ai-toggle"]');
  await page.waitForTimeout(500);

  // Verify AI mode is active
  const aiActive = await page.evaluate(() => {
    return document.querySelector('[data-testid="ai-toggle"]')?.classList.contains('active');
  });
  console.log('AI Mode active:', aiActive);

  // Step 4: Watch the AI attempt multiple landings
  // The AI will automatically reset and try again
  const numAttempts = 10;
  console.log(`Running ${numAttempts} AI landing attempts...`);

  for (let attempt = 1; attempt <= numAttempts; attempt++) {
    console.log(`\n--- Attempt ${attempt} ---`);

    // Wait for landing or crash with polling
    let gameEnded = false;
    for (let i = 0; i < 300 && !gameEnded; i++) {
      await page.waitForTimeout(100);
      const state = await page.evaluate(() => window.gameState);
      if (state === 'landed' || state === 'crashed') {
        gameEnded = true;
      }
    }

    // Get result
    const result = await page.evaluate(() => ({
      gameState: window.gameState,
      rocketState: window.rocketState,
      agentStats: window.agentStats
    }));

    console.log(`Result: ${result.gameState}`);
    console.log(`Final velocity: ${result.rocketState?.velocityY?.toFixed(2)} m/s`);
    console.log(`Fuel remaining: ${result.rocketState?.fuel?.toFixed(1)}%`);
    console.log(`Success rate: ${result.agentStats?.successRate}%`);

    // Wait for auto-reset (AI mode auto-resets)
    if (attempt < numAttempts) {
      await page.waitForTimeout(800);

      // Wait for simulation to restart
      for (let i = 0; i < 30; i++) {
        const state = await page.evaluate(() => window.gameState);
        if (state === 'flying') break;
        await page.waitForTimeout(100);
      }
    }
  }

  // Step 5: Show final statistics
  const finalStats = await page.evaluate(() => window.agentStats);
  console.log('\n=== FINAL AI AGENT STATISTICS ===');
  console.log(`Total attempts: ${finalStats.totalAttempts}`);
  console.log(`Success rate: ${finalStats.successRate}%`);
  console.log(`Best landing velocity: ${finalStats.bestVelocity} m/s`);
  console.log(`Exploration rate: ${finalStats.explorationRate}%`);

  // Take a screenshot of final state
  await page.screenshot({ path: 'test-results/final-state.png' });

  // Keep recording for a moment to show final state
  await page.waitForTimeout(2000);

  console.log('\nSimulation complete! Video saved.');
});

test('Manual MCP Control Demo', async ({ page }) => {
  // Navigate to the rocket simulator
  await page.goto('http://localhost:5173');
  await page.waitForSelector('[data-testid="simulation-canvas"]');

  // Start simulation
  await page.click('[data-testid="start-button"]');
  await page.waitForTimeout(500);

  console.log('Demonstrating MCP control interface...');

  // Control the rocket via MCP commands
  const controlSequence = [
    { thrust: 0.3, angle: 0, duration: 2000, desc: 'Initial gentle thrust' },
    { thrust: 0.1, angle: -10, duration: 1500, desc: 'Drift correction left' },
    { thrust: 0.5, angle: 5, duration: 2000, desc: 'Moderate thrust, slight right' },
    { thrust: 0.8, angle: 0, duration: 1000, desc: 'High thrust braking' },
    { thrust: 0.6, angle: 0, duration: 1500, desc: 'Controlled descent' },
    { thrust: 0.9, angle: 0, duration: 500, desc: 'Final landing burn' },
  ];

  for (const cmd of controlSequence) {
    console.log(`MCP Command: ${cmd.desc}`);
    console.log(`  Thrust: ${cmd.thrust * 100}%, Angle: ${cmd.angle}°`);

    await page.evaluate(({ thrust, angle }) => {
      window.mcpControl.setThrust(thrust);
      window.mcpControl.setThrustAngle(angle);
    }, { thrust: cmd.thrust, angle: cmd.angle });

    // Log state during control
    const state = await page.evaluate(() => window.mcpControl.getState());
    console.log(`  Altitude: ${(500 - state.y).toFixed(0)}m, Velocity: ${state.velocityY.toFixed(2)} m/s`);

    await page.waitForTimeout(cmd.duration);

    // Check if landed/crashed
    const gameState = await page.evaluate(() => window.gameState);
    if (gameState === 'landed' || gameState === 'crashed') {
      console.log(`\nFlight ended: ${gameState}`);
      break;
    }
  }

  await page.waitForTimeout(2000);
});
