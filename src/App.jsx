import { useRef, useEffect, useState, useCallback } from 'react';
import './App.css'

// Physics constants
const GRAVITY = 1.62;
const MAX_THRUST = 20;
const FUEL_CONSUMPTION_RATE = 0.5;
const SAFE_LANDING_VELOCITY = 4;

// Landing stand position (right side)
const LANDING_PAD_X = 320;
const LANDING_PAD_WIDTH = 50;
const LANDING_PAD_LEFT = LANDING_PAD_X - LANDING_PAD_WIDTH / 2;
const LANDING_PAD_RIGHT = LANDING_PAD_X + LANDING_PAD_WIDTH / 2;

// Weather types
const WEATHER_TYPES = ['calm', 'wind_left', 'wind_right'];

// AI Control
const AI_CONTROL_FILE = '/ai-control.json';
const AI_HISTORY_KEY = 'claude_ai_history';

function App() {
  const canvasRef = useRef(null);
  const animationRef = useRef(null);
  const [gameState, setGameState] = useState('ready');
  const [aiMode, setAiMode] = useState(true);
  const [weather, setWeather] = useState('calm');
  const [windStrength, setWindStrength] = useState(0);

  // AI Control scales - CONTINUOUS thrust, tilt for flaps
  const [aiControls, setAiControls] = useState({
    thrust: 0,      // 0-1 power (stays on until set to 0)
    tilt: 0,        // -1 to +1 tilts rocket body via flaps
    thrustOn: false // explicit on/off for continuous thrust
  });

  // Persistent thrust state
  const persistentThrustRef = useRef(0);

  const [actionHistory, setActionHistory] = useState([]);
  const [lastUpdate, setLastUpdate] = useState(null);

  // Rocket state
  const rocketRef = useRef({
    x: 100, y: 50,
    velocityX: 0, velocityY: 0,
    thrust: 0, thrustAngle: 0,
    fuel: 100, rotation: 0
  });

  // Random weather on reset - GENTLE wind
  const pickRandomWeather = useCallback(() => {
    const types = ['calm', 'wind_left', 'wind_right'];
    const w = types[Math.floor(Math.random() * types.length)];
    setWeather(w);
    if (w === 'wind_left') {
      setWindStrength(-0.5 - Math.random() * 1); // -0.5 to -1.5 (gentle)
    } else if (w === 'wind_right') {
      setWindStrength(0.5 + Math.random() * 1); // 0.5 to 1.5 (gentle)
    } else {
      setWindStrength(0);
    }
  }, []);

  // Load AI controls - FASTER polling (50ms)
  // CONTINUOUS THRUST: thrust stays at set level until changed
  const loadAIControls = useCallback(async () => {
    try {
      const response = await fetch(AI_CONTROL_FILE + '?t=' + Date.now());
      if (response.ok) {
        const data = await response.json();

        // If thrustOn is explicitly set, use thrust value; otherwise keep current
        const newThrust = data.thrustOn !== undefined
          ? (data.thrustOn ? Math.max(0, Math.min(1, data.thrust ?? 0.5)) : 0)
          : (data.thrust !== undefined ? Math.max(0, Math.min(1, data.thrust)) : persistentThrustRef.current);

        persistentThrustRef.current = newThrust;

        setAiControls({
          thrust: newThrust,
          tilt: Math.max(-1, Math.min(1, data.tilt ?? 0)),
          thrustOn: newThrust > 0
        });
        setLastUpdate(new Date().toLocaleTimeString());
      }
    } catch (e) {}
  }, []);

  // Poll faster - every 50ms for quicker response
  useEffect(() => {
    if (aiMode) {
      loadAIControls();
      const interval = setInterval(loadAIControls, 50);
      return () => clearInterval(interval);
    }
  }, [aiMode, loadAIControls]);

  // Record action
  const recordAction = useCallback((state, controls, result, onPad) => {
    const entry = {
      timestamp: new Date().toISOString(),
      state: {
        altitude: +(500 - state.y).toFixed(1),
        velocityY: +state.velocityY.toFixed(2),
        velocityX: +state.velocityX.toFixed(2),
        fuel: +state.fuel.toFixed(1),
        x: +state.x.toFixed(1),
        targetX: LANDING_PAD_X,
        distanceToTarget: +(LANDING_PAD_X - state.x).toFixed(1),
        wind: windStrength
      },
      controls: { ...controls },
      result,
      onPad
    };

    setActionHistory(prev => {
      const newHistory = [...prev, entry].slice(-1000);
      localStorage.setItem(AI_HISTORY_KEY, JSON.stringify(newHistory));
      return newHistory;
    });
    return entry;
  }, [windStrength]);

  // Load history
  useEffect(() => {
    try {
      const saved = localStorage.getItem(AI_HISTORY_KEY);
      if (saved) setActionHistory(JSON.parse(saved));
    } catch (e) {}
  }, []);

  // Expose state for Claude - includes target and wind!
  useEffect(() => {
    const rocket = rocketRef.current;
    window.ROCKET_STATE = {
      altitude: +(500 - rocket.y).toFixed(1),
      velocityY: +rocket.velocityY.toFixed(2),
      velocityX: +rocket.velocityX.toFixed(2),
      fuel: +rocket.fuel.toFixed(1),
      x: +rocket.x.toFixed(1),
      // TARGET INFO - Claude needs this!
      targetX: LANDING_PAD_X,
      distanceToTarget: +(LANDING_PAD_X - rocket.x).toFixed(1),
      // WEATHER INFO
      weather,
      wind: +windStrength.toFixed(2),
      gameState,
      currentControls: aiControls
    };
  }, [gameState, aiControls, weather, windStrength]);

  const resetGame = useCallback(() => {
    rocketRef.current = {
      x: 50 + Math.random() * 100, // Start on left side
      y: 50,
      velocityX: 0,
      velocityY: 0,
      thrust: 0, thrustAngle: 0,
      fuel: 100, rotation: 0
    };
    pickRandomWeather();
    setGameState('ready');
  }, [pickRandomWeather]);

  const startGame = useCallback(() => {
    if (gameState === 'ready') setGameState('flying');
  }, [gameState]);

  // Apply AI controls - CONTINUOUS THRUST with TILT (flaps)
  const applyAIControls = useCallback(() => {
    const rocket = rocketRef.current;

    // Thrust is continuous - stays at set value
    rocket.thrust = Math.max(0, Math.min(1, aiControls.thrust));

    // Tilt controls rocket rotation via flaps (-1 to +1 -> -45 to +45 degrees)
    // This tilts the ENTIRE rocket body
    const targetRotation = aiControls.tilt * 45;
    // Smooth rotation toward target (flaps gradually tilt the rocket)
    const rotationSpeed = 3; // degrees per frame
    const rotationDiff = targetRotation - rocket.rotation;
    rocket.rotation += Math.sign(rotationDiff) * Math.min(Math.abs(rotationDiff), rotationSpeed);

    // Thrust angle follows rocket body rotation
    rocket.thrustAngle = rocket.rotation;
  }, [aiControls]);

  // Physics update with WIND
  const updatePhysics = useCallback((dt) => {
    const rocket = rocketRef.current;
    if (gameState !== 'flying') return;

    if (aiMode) applyAIControls();

    // Apply thrust
    if (rocket.thrust > 0 && rocket.fuel > 0) {
      const thrustMagnitude = rocket.thrust * MAX_THRUST;
      const thrustRadians = (rocket.thrustAngle * Math.PI) / 180;

      rocket.velocityY -= thrustMagnitude * Math.cos(thrustRadians) * dt;
      rocket.velocityX += thrustMagnitude * Math.sin(thrustRadians) * dt;
      rocket.fuel -= rocket.thrust * FUEL_CONSUMPTION_RATE * dt * 20;
      rocket.fuel = Math.max(0, rocket.fuel);
    }

    // Apply WIND force
    rocket.velocityX += windStrength * dt * 0.5;

    // Gravity and movement
    const timeScale = 20;
    rocket.velocityY += GRAVITY * dt;
    rocket.x += rocket.velocityX * dt * timeScale;
    rocket.y += rocket.velocityY * dt * timeScale;
    rocket.x = Math.max(20, Math.min(380, rocket.x));
    // Rotation is now controlled by flaps (tilt), not velocity

    // Landing check - STAND is at y=440, ground is y=460
    const onPad = rocket.x >= LANDING_PAD_LEFT && rocket.x <= LANDING_PAD_RIGHT;
    const standLevel = 440; // Elevated hangar stand
    const groundLevel = 460;

    // Check if landing on the stand (hangar)
    if (onPad && rocket.y >= standLevel) {
      rocket.y = standLevel;
      const speed = Math.sqrt(rocket.velocityX ** 2 + rocket.velocityY ** 2);
      const softLanding = speed < SAFE_LANDING_VELOCITY && Math.abs(rocket.rotation) < 15;

      const result = softLanding ? 'landed' : 'crashed';
      setGameState(result);
      recordAction(rocket, aiControls, result, true);
    }
    // Hit the ground (not on stand) = always crash
    else if (rocket.y >= groundLevel) {
      rocket.y = groundLevel;
      setGameState('crashed');
      recordAction(rocket, aiControls, 'crashed', false);
    }
  }, [gameState, aiMode, aiControls, applyAIControls, recordAction, windStrength]);

  // Render with landing stand and wind indicator
  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rocket = rocketRef.current;

    // Background
    ctx.fillStyle = '#0a0a20';
    ctx.fillRect(0, 0, 400, 500);

    // Stars
    ctx.fillStyle = '#fff';
    for (let i = 0; i < 50; i++) {
      ctx.fillRect((i * 37) % 400, (i * 23) % 450, 1, 1);
    }

    // Wind particles
    if (weather !== 'calm') {
      ctx.fillStyle = 'rgba(255,255,255,0.3)';
      const windDir = windStrength > 0 ? 1 : -1;
      for (let i = 0; i < 20; i++) {
        const x = ((Date.now() / 10 * windDir + i * 50) % 400 + 400) % 400;
        const y = (i * 37) % 400 + 50;
        ctx.fillRect(x, y, 8, 1);
      }
    }

    // Ground
    ctx.fillStyle = '#3a3a4a';
    ctx.fillRect(0, 460, 400, 40);

    // Landing Stand (right side) - elevated platform
    ctx.fillStyle = '#666';
    ctx.fillRect(LANDING_PAD_LEFT, 440, LANDING_PAD_WIDTH, 20);
    // Stand legs
    ctx.fillRect(LANDING_PAD_LEFT + 5, 455, 5, 10);
    ctx.fillRect(LANDING_PAD_RIGHT - 10, 455, 5, 10);
    // Landing pad top
    ctx.fillStyle = '#4aff4a';
    ctx.fillRect(LANDING_PAD_LEFT + 5, 438, LANDING_PAD_WIDTH - 10, 4);
    // Target marker
    ctx.fillStyle = '#fff';
    ctx.font = '10px monospace';
    ctx.fillText('TARGET', LANDING_PAD_X - 20, 435);

    // Rocket
    ctx.save();
    ctx.translate(rocket.x, rocket.y);
    ctx.rotate((rocket.rotation * Math.PI) / 180);

    const rocketColor = gameState === 'crashed' ? '#ff3333' :
                        gameState === 'missed' ? '#ffaa00' : '#e0e0e0';
    ctx.fillStyle = rocketColor;
    ctx.beginPath();
    ctx.moveTo(0, -25);
    ctx.lineTo(-10, 15);
    ctx.lineTo(10, 15);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#4a9eff';
    ctx.beginPath();
    ctx.arc(0, -5, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ff6b35';
    ctx.beginPath();
    ctx.moveTo(-10, 10); ctx.lineTo(-18, 20); ctx.lineTo(-10, 20);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(10, 10); ctx.lineTo(18, 20); ctx.lineTo(10, 20);
    ctx.closePath();
    ctx.fill();

    if (rocket.thrust > 0 && rocket.fuel > 0) {
      const flameHeight = 10 + rocket.thrust * 30;
      const gradient = ctx.createLinearGradient(0, 15, 0, 15 + flameHeight);
      gradient.addColorStop(0, '#ff6b35');
      gradient.addColorStop(0.5, '#ffcc00');
      gradient.addColorStop(1, 'transparent');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.moveTo(-8, 15);
      ctx.lineTo(0, 15 + flameHeight + Math.random() * 10);
      ctx.lineTo(8, 15);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();

    // HUD
    ctx.fillStyle = '#fff';
    ctx.font = '12px monospace';
    ctx.fillText(`Alt: ${(500 - rocket.y).toFixed(0)}m`, 10, 20);
    ctx.fillText(`Vel: ${rocket.velocityY.toFixed(1)} m/s`, 10, 35);
    ctx.fillText(`Fuel: ${rocket.fuel.toFixed(0)}%`, 10, 50);
    ctx.fillText(`X: ${rocket.x.toFixed(0)} → ${LANDING_PAD_X}`, 10, 65);
    ctx.fillText(`Dist: ${(LANDING_PAD_X - rocket.x).toFixed(0)}px`, 10, 80);

    // Weather indicator
    ctx.fillStyle = weather === 'calm' ? '#4aff4a' :
                    weather === 'wind_left' ? '#ff9900' : '#ff9900';
    ctx.fillText(`Wind: ${weather} (${windStrength.toFixed(1)})`, 10, 95);

    if (aiMode) {
      ctx.fillStyle = '#4aff4a';
      ctx.fillText('CLAUDE AI', 10, 110);
    }

    // Result messages
    if (gameState === 'landed') {
      ctx.fillStyle = '#4aff4a';
      ctx.font = 'bold 20px monospace';
      ctx.fillText('LANDED ON TARGET!', 100, 250);
    } else if (gameState === 'missed') {
      ctx.fillStyle = '#ffaa00';
      ctx.font = 'bold 20px monospace';
      ctx.fillText('MISSED TARGET!', 115, 250);
    } else if (gameState === 'crashed') {
      ctx.fillStyle = '#ff4a4a';
      ctx.font = 'bold 20px monospace';
      ctx.fillText('CRASHED!', 145, 250);
    } else if (gameState === 'ready') {
      ctx.fillStyle = '#fff';
      ctx.font = '14px monospace';
      ctx.fillText('Land on the TARGET stand', 100, 240);
      ctx.fillText('Click START', 150, 260);
    }
  }, [gameState, aiMode, weather, windStrength]);

  // Game loop
  useEffect(() => {
    let lastTime = performance.now();
    const gameLoop = (currentTime) => {
      const dt = Math.min((currentTime - lastTime) / 1000, 0.1);
      lastTime = currentTime;
      updatePhysics(dt);
      render();
      animationRef.current = requestAnimationFrame(gameLoop);
    };
    animationRef.current = requestAnimationFrame(gameLoop);
    return () => cancelAnimationFrame(animationRef.current);
  }, [updatePhysics, render]);

  // Initialize weather on mount
  useEffect(() => {
    pickRandomWeather();
  }, [pickRandomWeather]);

  // Expose SET_WEATHER for tests to set fixed wind conditions
  useEffect(() => {
    window.SET_WEATHER = (weatherType, strength) => {
      setWeather(weatherType);
      setWindStrength(strength);
    };
    return () => { delete window.SET_WEATHER; };
  }, []);

  const ScaleBar = ({ label, value, color, description }) => {
    const percentage = ((value + 1) / 2) * 100;
    return (
      <div className="scale-bar">
        <div className="scale-header">
          <span className="scale-label">{label}</span>
          <span className="scale-value" style={{ color }}>{value.toFixed(2)}</span>
        </div>
        <div className="scale-track">
          <div className="scale-marks"><span>-1</span><span>0</span><span>+1</span></div>
          <div className="scale-bar-bg">
            <div className="scale-center" />
            <div className="scale-fill" style={{
              left: value >= 0 ? '50%' : `${percentage}%`,
              width: `${Math.abs(value) * 50}%`,
              backgroundColor: color
            }} />
            <div className="scale-thumb" style={{ left: `${percentage}%` }} />
          </div>
        </div>
        <div className="scale-desc">{description}</div>
      </div>
    );
  };

  const rocket = rocketRef.current;

  return (
    <div className="app-container">
      <h1>CalSpace - 2D</h1>
      <p className="subtitle">Land on the TARGET with wind!</p>

      <div className="main-content">
        <canvas ref={canvasRef} width={400} height={500} />

        <div className="ai-panel">
          <h2>AI Control</h2>

          <ScaleBar label="THRUST" value={aiControls.thrust} color="#ff6b35" description="0-1 power (continuous)" />
          <ScaleBar label="TILT" value={aiControls.tilt} color="#4a9eff" description="-1 left, +1 right (flaps)" />
          <div style={{fontSize: '0.8rem', color: aiControls.thrustOn ? '#4aff4a' : '#ff4a4a', textAlign: 'center', margin: '0.5rem 0'}}>
            THRUST: {aiControls.thrustOn ? 'ON' : 'OFF'}
          </div>

          <div className="weather-box">
            <h3>Weather</h3>
            <p className={`weather-${weather}`}>
              {weather === 'calm' ? '🌤 Calm' :
               weather === 'wind_left' ? '💨← Wind Left' : '→💨 Wind Right'}
            </p>
            <p>Strength: {windStrength.toFixed(2)}</p>
          </div>

          <div className="state-box">
            <h3>State (for Claude)</h3>
            <pre style={{fontSize: '11px'}}>
{JSON.stringify({
  altitude: +(500 - rocket.y).toFixed(1),
  x: +rocket.x.toFixed(1),
  targetX: LANDING_PAD_X,
  distToTarget: +(LANDING_PAD_X - rocket.x).toFixed(1),
  velY: +rocket.velocityY.toFixed(2),
  velX: +rocket.velocityX.toFixed(2),
  wind: +windStrength.toFixed(2),
  fuel: +rocket.fuel.toFixed(1)
}, null, 2)}
            </pre>
          </div>

          <div className="buttons">
            <button onClick={startGame} disabled={gameState === 'flying'}>Start</button>
            <button onClick={resetGame}>Reset</button>
            <button onClick={() => setAiMode(!aiMode)} className={aiMode ? 'active' : ''}>
              AI: {aiMode ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="history-box">
            <h3>History ({actionHistory.length})</h3>
            <div className="history-list">
              {actionHistory.slice(-5).reverse().map((h, i) => (
                <div key={i} className={`history-item ${h.result}`}>
                  {h.result} {h.onPad ? '✓' : '✗'} wind:{h.state.wind?.toFixed(1)}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default App
