const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const path = require('path');
const OpenAI = require('openai');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const originalConsoleInfo = console.info;

function sendLogToClients(level, ...args) {
  const timestamp = new Date().toISOString();
  const message = args.map(arg => {
    if (typeof arg === 'object') {
      try {
        return JSON.stringify(arg, null, 2);
      } catch (e) {
        return String(arg);
      }
    }
    return String(arg);
  }).join(' ');
  
  io.emit('serverLog', {
    timestamp,
    level,
    message
  });
}

console.log = function(...args) {
  originalConsoleLog.apply(console, args);
  sendLogToClients('log', ...args);
};

console.error = function(...args) {
  originalConsoleError.apply(console, args);
  sendLogToClients('error', ...args);
};

console.warn = function(...args) {
  originalConsoleWarn.apply(console, args);
  sendLogToClients('warn', ...args);
};

console.info = function(...args) {
  originalConsoleInfo.apply(console, args);
  sendLogToClients('info', ...args);
};

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const GRID_WIDTH = 100;
const GRID_HEIGHT = 50;
const SECTION_WIDTH = 25;
const SECTION_HEIGHT = 25;
const SECTIONS_COLS = 4;
const SECTIONS_ROWS = 2;

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

let grid = Array(GRID_HEIGHT).fill().map(() => Array(GRID_WIDTH).fill(null));
let currentTask = '';
let currentModel = 'gpt-5';
let currentEffort = null;
let taskStartTime = null;
let taskEndTime = null;
let sectionTimings = {};
let taskHistory = [];
let coordinatorPlan = null;

const sections = [];
for (let row = 0; row < SECTIONS_ROWS; row++) {
  for (let col = 0; col < SECTIONS_COLS; col++) {
    sections.push({
      id: row * SECTIONS_COLS + col,
      startX: col * SECTION_WIDTH,
      startY: row * SECTION_HEIGHT,
      endX: (col + 1) * SECTION_WIDTH - 1,
      endY: (row + 1) * SECTION_HEIGHT - 1,
      isProcessing: false
    });
  }
}

async function getCoordinatorPlan(task, model = 'gpt-5') {
  try {
    const prompt = `You are a coordinator AI for a collaborative drawing project. Your task is to create a general plan for drawing "${task}" on a ${GRID_WIDTH}x${GRID_HEIGHT} pixel canvas divided into ${SECTIONS_COLS}x${SECTIONS_ROWS} sections (8 sections total, each ${SECTION_WIDTH}x${SECTION_HEIGHT} pixels).

IMPORTANT: Section numbering starts from 0 and goes from left to right, top to bottom:
- Row 0 (top row): Section 0 (left), Section 1, Section 2, Section 3 (right)
- Row 1 (bottom row): Section 4 (left), Section 5, Section 6, Section 7 (right)

So the sections are arranged like this:
[Section 0] [Section 1] [Section 2] [Section 3]
[Section 4] [Section 5] [Section 6] [Section 7]

Section IDs range from 0 to 7 (0-based indexing). Always use sectionId values 0, 1, 2, 3, 4, 5, 6, 7.

Create a detailed plan that describes:
1. What should be drawn overall
2. How the canvas should be divided conceptually (what goes in each section)
3. Key guidelines for each section to ensure they work together seamlessly
4. Recommended color palette (provide a list of hex colors that work well together, but artists can use any colors that fit the scheme)
5. Color scheme and style recommendations
6. Important alignment points between sections

IMPORTANT: Each artist will draw ONLY the portion of the circle that intersects their 25x25 section. They should draw a CURVED ARC, not fill the entire section. The background color should be consistent across all sections, but artists should NOT explicitly fill every pixel with background color - only specify pixels that are part of the circle (outline and optional fill).

The plan should be clear and actionable so that 8 independent AI artists can work on their sections and create a cohesive final image.

For the color palette, provide a list of recommended hex colors (e.g., ["#000000", "#FF0000", "#00FF00"]). Artists should prefer these colors but can use any colors that fit the overall scheme. IMPORTANT: All sections must use the SAME background color (choose one: #FFFFFF or #F4F4F4).

Provide your plan in a structured format that can guide the section artists.`;

    const completion = await openai.responses.create({
      model: model,
      input: [
        {
          role: "system",
          content: [
            { type: "input_text", text: "You are a coordinator AI that creates detailed plans for collaborative drawing projects. Provide clear, structured guidance for multiple AI artists working on different sections of a canvas. IMPORTANT: Section IDs use 0-based indexing (0-7). Sections are numbered left-to-right, top-to-bottom: Top row: 0,1,2,3 | Bottom row: 4,5,6,7. Always use sectionId values 0, 1, 2, 3, 4, 5, 6, 7." }
          ]
        },
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt }
          ]
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "coordinator_plan",
          strict: true,
          schema: {
            type: "object",
            properties: {
              overallDescription: {
                type: "string",
                description: "Brief description of what should be drawn overall"
              },
              sectionGuidelines: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    sectionId: { 
                      type: "integer", 
                      minimum: 0, 
                      maximum: 7,
                      description: "Section ID from 0 to 7. Sections are numbered left-to-right, top-to-bottom: Top row: 0,1,2,3 | Bottom row: 4,5,6,7. Each section is 25x25 pixels. Coordinates within each section use 1-based indexing (1-25 for both x and y)."
                    },
                    description: { type: "string" },
                    keyElements: { type: "string" },
                    alignmentNotes: { type: "string" }
                  },
                  required: ["sectionId", "description", "keyElements", "alignmentNotes"],
                  additionalProperties: false
                },
                minItems: 8,
                maxItems: 8
              },
              palette: {
                type: "array",
                items: {
                  type: "string",
                  pattern: "^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$"
                },
                description: "Recommended color palette as array of hex colors. Artists should prefer these but can use any colors that fit the scheme."
              },
              colorScheme: {
                type: "string",
                description: "Description of the color scheme and how colors should be used"
              },
              styleGuidelines: {
                type: "string",
                description: "Style and approach guidelines for consistency"
              }
            },
            required: ["overallDescription", "sectionGuidelines", "palette", "colorScheme", "styleGuidelines"],
            additionalProperties: false
          }
        }
      }
    });

    const responseText = (completion.output_text || (completion.output && completion.output[0] && completion.output[0].content && completion.output[0].content[0] && completion.output[0].content[0].text) || "").trim();
    
    console.log(`\n=== COORDINATOR PLAN ===`);
    console.log(responseText);
    console.log(`=== END COORDINATOR PLAN ===\n`);
    
    try {
      const plan = JSON.parse(responseText);
      return plan;
    } catch (parseError) {
      console.log(`Parse error for coordinator plan:`, parseError.message);
      return {
        overallDescription: `Draw "${task}" across the canvas`,
        sectionGuidelines: Array(8).fill(null).map((_, i) => ({
          sectionId: i,
          description: `Section ${i}: Part of ${task}`,
          keyElements: "",
          alignmentNotes: ""
        })),
        palette: ["#000000", "#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FFFFFF"],
        colorScheme: "Use standard colors: black, red, green, blue, yellow, white",
        styleGuidelines: "Create a cohesive image that spans all sections"
      };
    }
  } catch (error) {
    console.error(`Error calling coordinator:`, error.message);
    return null;
  }
}

async function getLLMResponse(sectionId, task, sectionData, model = 'gpt-5', effort = null, plan = null) {
  const sectionStartTime = Date.now();
  try {
    const sectionRow = Math.floor(sectionId / SECTIONS_COLS);
    const sectionCol = sectionId % SECTIONS_COLS;
    
    let prompt = `You are an AI artist working on a collaborative drawing project. You control a ${SECTION_WIDTH}x${SECTION_HEIGHT} pixel section of a larger ${GRID_WIDTH}x${GRID_HEIGHT} canvas.

IMPORTANT SECTION NUMBERING:
- Section IDs start from 0 (0-based indexing)
- Sections are numbered from left to right, top to bottom
- Top row: Section 0 (leftmost), Section 1, Section 2, Section 3 (rightmost)
- Bottom row: Section 4 (leftmost), Section 5, Section 6, Section 7 (rightmost)

YOUR SECTION INFORMATION:
- Section ID: ${sectionId} (this is your unique identifier, 0-based)
- Position in grid: Column ${sectionCol + 1} of ${SECTIONS_COLS}, Row ${sectionRow + 1} of ${SECTIONS_ROWS} (1-based position for human readability)
- Global pixel coordinates: Your section covers pixels from (${sectionData.position.x}, ${sectionData.position.y}) to (${sectionData.position.x + SECTION_WIDTH - 1}, ${sectionData.position.y + SECTION_HEIGHT - 1}) on the global canvas
- Note: Global pixel coordinates use 0-based indexing (top-left corner is 0,0)

Task: "${task}"`;

    if (plan && plan.sectionGuidelines) {
      const sectionGuideline = plan.sectionGuidelines.find(g => g.sectionId === sectionId);
      prompt += `\n\nCOORDINATOR'S PLAN:`;
      
      if (sectionGuideline) {
        prompt += `\n\nYOUR SECTION (ID: ${sectionId}, 0-based) SPECIFIC GUIDELINES:
- Description: ${sectionGuideline.description || 'Part of the overall drawing'}
${sectionGuideline.keyElements ? `- Key Elements: ${sectionGuideline.keyElements}` : ''}
${sectionGuideline.alignmentNotes ? `- Alignment Notes: ${sectionGuideline.alignmentNotes}` : ''}`;
      }
      
      prompt += `\n\nOVERALL PLAN:
- Overall Description: ${plan.overallDescription || 'Create a cohesive drawing'}
${plan.palette && Array.isArray(plan.palette) && plan.palette.length > 0 ? `- Recommended Palette: ${plan.palette.join(', ')} (prefer these colors, but you can use any colors that fit the scheme)` : ''}
- Color Scheme: ${plan.colorScheme || 'Use standard colors'}
- Style Guidelines: ${plan.styleGuidelines || 'Maintain consistency across sections'}

Follow the coordinator's plan closely to ensure your section aligns perfectly with neighboring sections. Use the recommended palette colors when appropriate, but feel free to use any colors that fit the overall color scheme.`;
    } else {
      prompt += `\n\nIMPORTANT: You are working with other AI artists who do NOT know what you plan to draw. They only see the same task description. For successful collaboration, you must be MAXIMALLY PREDICTABLE in your approach:

1. Think about the most OBVIOUS and CONVENTIONAL way to interpret the task
2. Consider what a typical person would expect to see in your position on the canvas
3. Use standard, recognizable patterns and shapes
4. Avoid abstract or unusual interpretations
5. Make choices that other AIs would likely make in the same situation`;
    }

    prompt += `\n\nCRITICAL RULES:
1. Do NOT draw a complete standalone figure inside your section
2. Draw ONLY the portion of the circle that intersects your section - this means you will draw a CURVED ARC, not a filled shape
3. Your pixels should align with neighbors so that edges and lines continue seamlessly across section borders
4. Do NOT fill the entire section with background color - only specify pixels that are part of the circle outline (and optionally fill if the coordinator plan specifies it)
5. If drawing a circle outline, draw ONLY the pixels that form the arc passing through your section

Your goal is to create something that fits perfectly with the other sections${plan ? ' according to the coordinator\'s plan' : ', so predictable that other AI artists, working independently, will naturally create complementary parts'}.

COORDINATE SYSTEMS:
- Global canvas coordinates: 0-based (top-left corner is 0,0), x goes right, y goes down
- Section-local coordinates: 1-based (top-left corner of your section is 1,1), x goes right, y goes down
- When providing coordinates, use 1-based coordinates RELATIVE TO YOUR SECTION (not global coordinates)
- VALID RANGE: x must be from 1 to ${SECTION_WIDTH} (inclusive), y must be from 1 to ${SECTION_HEIGHT} (inclusive)
- INVALID examples: [0,1], [${SECTION_WIDTH + 1},1], [1,0], [1,${SECTION_HEIGHT + 1}] - these will be rejected

Create coordinates for pixels to fill. Use 1-based coordinates relative to your section (1-${SECTION_WIDTH} for x, 1-${SECTION_HEIGHT} for y). 

CRITICAL COORDINATE RULES: 
- x coordinate MUST be an INTEGER between 1 and ${SECTION_WIDTH} (inclusive) - valid values: 1, 2, 3, ..., ${SECTION_WIDTH}
- y coordinate MUST be an INTEGER between 1 and ${SECTION_HEIGHT} (inclusive) - valid values: 1, 2, 3, ..., ${SECTION_HEIGHT}
- DO NOT use coordinates like [0,y] or [${SECTION_WIDTH + 1},y] or [x,0] or [x,${SECTION_HEIGHT + 1}] - these are OUT OF BOUNDS and will be rejected
- DO NOT use decimal numbers like [1.5, 2] or [3, 4.7] - only integers are allowed
- You are drawing ONLY the portion of the circle that intersects your section - do NOT fill the entire section with pixels

Use a compact format:
- For points: {"points": {"#000000": [[1,2], [12,1]]}} where keys are hex colors and values are arrays of [x, y] coordinates (1-based, relative to your section, x from 1 to ${SECTION_WIDTH}, y from 1 to ${SECTION_HEIGHT})
- For lines: {"lines": {"#00AA00": {"from": [1,1], "to": [10,1]}}} where keys are hex colors and values specify line endpoints (1-based, relative to your section, both coordinates must be within 1-${SECTION_WIDTH} for x and 1-${SECTION_HEIGHT} for y)

Remember: The top-left pixel of your section is at (1,1) in section-local coordinates, and at (${sectionData.position.x},${sectionData.position.y}) in global coordinates.

${plan ? `Follow the coordinator's plan and color scheme recommendations. ${plan.palette && Array.isArray(plan.palette) && plan.palette.length > 0 ? `Prefer colors from the recommended palette (${plan.palette.join(', ')}), but you can use any colors that fit the overall scheme.` : ''}` : 'Be conventional, predictable, and obvious in your artistic choices. Think: "What would most people expect to see here?"'}

Provide both the coordinates and a brief reasoning for your artistic choice.`;

    console.log(`\n=== PROMPT FOR SECTION ${sectionId} ===`);
    console.log(prompt);
    console.log(`=== END PROMPT FOR SECTION ${sectionId} ===\n`);

    const completion = await openai.responses.create({
      model: model,
      input: [
        {
          role: "system",
          content: [
            { type: "input_text", text: "You are a creative AI artist working on a collaborative drawing project. Respond with pixel coordinates for your section using 1-based indexing and include a hex color for each pixel. Do not draw a standalone figure; draw only your section's portion of one global figure spanning all sections." }
          ]
        },
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt }
          ]
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "pixel_coordinates",
          strict: true,
          schema: {
            type: "object",
            properties: {
              points: {
                type: "object",
                patternProperties: {
                  "^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$": {
                    type: "array",
                    type: "array",
                    items: {
                      type: "array",
                      items: { type: "integer", minimum: 1, maximum: 25 },
                      minItems: 2,
                      maxItems: 2
                    }
                  }
                },
                additionalProperties: false,
                description: `Object where keys are hex colors and values are arrays of [x, y] coordinates. x must be integer 1-${SECTION_WIDTH}, y must be integer 1-${SECTION_HEIGHT}. Example: {"#000000": [[1,2], [12,1]]}`
              },
              lines: {
                type: "object",
                patternProperties: {
                  "^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$": {
                    type: "object",
                    properties: {
                      from: {
                        type: "array",
                        items: { type: "integer", minimum: 1, maximum: 25 },
                        minItems: 2,
                        maxItems: 2
                      },
                      to: {
                        type: "array",
                        items: { type: "integer", minimum: 1, maximum: 25 },
                        minItems: 2,
                        maxItems: 2
                      }
                    },
                    required: ["from", "to"],
                    additionalProperties: false
                  }
                },
                additionalProperties: false,
                description: `Object where keys are hex colors and values are objects with 'from' and 'to' coordinates. All coordinates must be integers: x from 1 to ${SECTION_WIDTH}, y from 1 to ${SECTION_HEIGHT}. Example: {"#00AA00": {"from": [1,1], "to": [10,1]}}`
              },
              reasoning: {
                type: "string",
                description: "Brief explanation of the artistic choice for this section, 40 words max"
              }
            },
            required: ["reasoning"],
            additionalProperties: false
          }
        }
      }
    });

    const responseText = (completion.output_text || (completion.output && completion.output[0] && completion.output[0].content && completion.output[0].content[0] && completion.output[0].content[0].text) || "").trim();
    
    console.log(`\n=== RESPONSE FROM SECTION ${sectionId} ===`);
    console.log(responseText);
    console.log(`=== END RESPONSE FROM SECTION ${sectionId} ===\n`);
    
    let pattern = [];
    try {
      const response = JSON.parse(responseText);
      
      if (response.reasoning) {
        console.log(`Section ${sectionId} reasoning: ${response.reasoning}`);
      }

      if (response.points) {
        for (const [color, points] of Object.entries(response.points)) {
          if (Array.isArray(points)) {
            for (const point of points) {
              if (Array.isArray(point) && point.length >= 2) {
                const x = point[0];
                const y = point[1];
                if (typeof x === 'number' && typeof y === 'number' && 
                    Number.isInteger(x) && Number.isInteger(y)) {
                  if (x >= 1 && x <= SECTION_WIDTH && y >= 1 && y <= SECTION_HEIGHT) {
                    pattern.push({ x: x - 1, y: y - 1, filled: 1, color: color || '#000000' });
                  } else {
                    console.warn(`Section ${sectionId}: Invalid coordinates [${x},${y}] - out of bounds (must be 1-${SECTION_WIDTH} for x, 1-${SECTION_HEIGHT} for y)`);
                  }
                } else {
                  console.warn(`Section ${sectionId}: Invalid coordinates [${x},${y}] - must be integers`);
                }
              }
            }
          }
        }
      }

      if (response.lines) {
        for (const [color, lineData] of Object.entries(response.lines)) {
          const lines = Array.isArray(lineData) ? lineData : [lineData];
          
          for (const line of lines) {
            if (line && typeof line === 'object') {
              const from = line.from;
              const to = line.to;
              if (Array.isArray(from) && Array.isArray(to) && 
                  from.length >= 2 && to.length >= 2) {
                const x1 = from[0];
                const y1 = from[1];
                const x2 = to[0];
                const y2 = to[1];
                
                const dx = Math.abs(x2 - x1);
                const dy = Math.abs(y2 - y1);
                const steps = Math.max(dx, dy);
                
                for (let i = 0; i <= steps; i++) {
                  const t = steps === 0 ? 0 : i / steps;
                  const x = Math.round(x1 + (x2 - x1) * t);
                  const y = Math.round(y1 + (y2 - y1) * t);
                  
                  if (x >= 1 && x <= SECTION_WIDTH && y >= 1 && y <= SECTION_HEIGHT) {
                    pattern.push({ x: x - 1, y: y - 1, filled: 1, color: color || '#000000' });
                  } else if (i === 0 || i === steps) {
                    console.warn(`Section ${sectionId}: Invalid line endpoint [${x},${y}] - out of bounds (must be 1-${SECTION_WIDTH} for x, 1-${SECTION_HEIGHT} for y)`);
                  }
                }
              }
            }
          }
        }
      }
    } catch (parseError) {
      console.log(`Parse error for section ${sectionId}, using fallback pattern:`, parseError.message);
      return generateFallbackPattern(task, sectionId);
    }

    const sectionEndTime = Date.now();
    const sectionDuration = sectionEndTime - sectionStartTime;
    sectionTimings[sectionId] = sectionDuration;
    
    console.log(`Section ${sectionId} completed in ${sectionDuration}ms`);
    
    return pattern;

  } catch (error) {
    console.error(`Error calling OpenAI for section ${sectionId}:`, error.message);
    const sectionEndTime = Date.now();
    const sectionDuration = sectionEndTime - sectionStartTime;
    sectionTimings[sectionId] = sectionDuration;
    return generateFallbackPattern(task, sectionId);
  }
}

function generateFallbackPattern(task, sectionId) {
  const pattern = [];
  const keywords = task.toLowerCase();
  const black = '#000000';
  
  if (keywords.includes('circle') || keywords.includes('круг')) {
    const centerX = SECTION_WIDTH / 2;
    const centerY = SECTION_HEIGHT / 2;
    const radius = Math.min(SECTION_WIDTH, SECTION_HEIGHT) / 4;
    
    for (let y = 0; y < SECTION_HEIGHT; y++) {
      for (let x = 0; x < SECTION_WIDTH; x++) {
        const distance = Math.sqrt((x - centerX) ** 2 + (y - centerY) ** 2);
        if (distance <= radius) {
          pattern.push({ x, y, filled: 1, color: black });
        }
      }
    }
  } else if (keywords.includes('line') || keywords.includes('линия')) {
    const isVertical = sectionId % 2 === 0;
    if (isVertical) {
      const x = Math.floor(SECTION_WIDTH / 2);
      for (let y = 0; y < SECTION_HEIGHT; y++) {
        pattern.push({ x, y, filled: 1, color: black });
      }
    } else {
      const y = Math.floor(SECTION_HEIGHT / 2);
      for (let x = 0; x < SECTION_WIDTH; x++) {
        pattern.push({ x, y, filled: 1, color: black });
      }
    }
  } else {
    for (let y = 0; y < SECTION_HEIGHT; y++) {
      for (let x = 0; x < SECTION_WIDTH; x++) {
        if (Math.random() < 0.2) {
          pattern.push({ x, y, filled: 1, color: black });
        }
      }
    }
  }
  
  return pattern;
}

app.post('/api/task', async (req, res) => {
  const { task, model = 'gpt-5', effort = null, useCoordinator = false } = req.body;
  currentTask = task;
  currentModel = model;
  currentEffort = effort;
  taskStartTime = Date.now();
  sectionTimings = {};
  coordinatorPlan = null;
  
  grid = Array(GRID_HEIGHT).fill().map(() => Array(GRID_WIDTH).fill(null));
  
  if (useCoordinator) {
    io.emit('coordinatorPlanning', { message: 'Analyzing task and canvas structure' });
    coordinatorPlan = await getCoordinatorPlan(task, model);
    if (coordinatorPlan) {
      io.emit('coordinatorPlanning', { message: 'Plan created successfully' });
      console.log('Coordinator plan:', JSON.stringify(coordinatorPlan, null, 2));
    } else {
      io.emit('coordinatorPlanning', { message: 'Plan creation failed, proceeding without plan' });
    }
  }
  
  io.emit('taskStarted', { task, grid, startTime: taskStartTime, coordinatorPlan });
  
  const promises = sections.map(async (section) => {
    section.isProcessing = true;
    io.emit('sectionUpdate', { sectionId: section.id, isProcessing: true });
    
    const sectionData = {
      position: { x: section.startX, y: section.startY },
      size: { width: SECTION_WIDTH, height: SECTION_HEIGHT },
      neighbors: getSectionNeighbors(section.id)
    };
    
    if (coordinatorPlan) {
      console.log(`Section ${section.id} will receive coordinator plan`);
    }
    
    const pattern = await getLLMResponse(section.id, task, sectionData, model, effort, coordinatorPlan);
    
    pattern.forEach(({ x, y, filled, color }) => {
      const globalX = section.startX + x;
      const globalY = section.startY + y;
      if (globalX < GRID_WIDTH && globalY < GRID_HEIGHT) {
        grid[globalY][globalX] = color || (filled ? '#000000' : null);
      }
    });
    
    section.isProcessing = false;
    io.emit('sectionUpdate', { 
      sectionId: section.id, 
      isProcessing: false, 
      processingTime: sectionTimings[section.id] 
    });
    io.emit('gridUpdate', { grid });
  });
  
  await Promise.all(promises);
  
  taskEndTime = Date.now();
  const totalTaskTime = taskEndTime - taskStartTime;
  const averageSectionTime = Object.values(sectionTimings).reduce((sum, time) => sum + time, 0) / sections.length;
  const maxSectionTime = Math.max(...Object.values(sectionTimings));
  const minSectionTime = Math.min(...Object.values(sectionTimings));
  
  const timingData = {
    totalTime: totalTaskTime,
    averageSectionTime,
    maxSectionTime,
    minSectionTime,
    sectionTimings,
    startTime: taskStartTime,
    endTime: taskEndTime
  };
  
  console.log(`Task completed in ${totalTaskTime}ms`);
  console.log(`Average section time: ${averageSectionTime.toFixed(2)}ms`);
  console.log(`Fastest section: ${minSectionTime}ms`);
  console.log(`Slowest section: ${maxSectionTime}ms`);
  
  const historyEntry = {
    id: Date.now(),
    task: currentTask,
    model: currentModel,
    effort: currentEffort,
    coordinatorPlan: coordinatorPlan,
    timing: timingData,
    completedAt: new Date().toISOString(),
    grid: JSON.parse(JSON.stringify(grid))
  };
  
  taskHistory.unshift(historyEntry);
  if (taskHistory.length > 50) {
    taskHistory = taskHistory.slice(0, 50);
  }
  
  io.emit('taskCompleted', { 
    grid, 
    task: currentTask, 
    model: currentModel,
    effort: currentEffort,
    coordinatorPlan: coordinatorPlan,
    timing: timingData 
  });
  io.emit('historyUpdated', { history: taskHistory });
  res.json({ success: true, message: 'Task completed', timing: timingData });
});

function getSectionNeighbors(sectionId) {
  const row = Math.floor(sectionId / SECTIONS_COLS);
  const col = sectionId % SECTIONS_COLS;
  const neighbors = [];
  
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const newRow = row + dr;
      const newCol = col + dc;
      if (newRow >= 0 && newRow < SECTIONS_ROWS && newCol >= 0 && newCol < SECTIONS_COLS) {
        neighbors.push(newRow * SECTIONS_COLS + newCol);
      }
    }
  }
  
  return neighbors;
}

app.get('/api/grid', (req, res) => {
  const timingData = taskStartTime && taskEndTime ? {
    totalTime: taskEndTime - taskStartTime,
    averageSectionTime: Object.values(sectionTimings).reduce((sum, time) => sum + time, 0) / sections.length,
    maxSectionTime: Math.max(...Object.values(sectionTimings)),
    minSectionTime: Math.min(...Object.values(sectionTimings)),
    sectionTimings,
    startTime: taskStartTime,
    endTime: taskEndTime
  } : null;
  
  res.json({ 
    grid, 
    currentTask, 
    currentModel,
    currentEffort,
    sections, 
    timing: timingData 
  });
});

app.get('/api/history', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  const offset = parseInt(req.query.offset) || 0;
  
  const paginatedHistory = taskHistory.slice(offset, offset + limit);
  
  res.json({
    history: paginatedHistory,
    total: taskHistory.length,
    limit,
    offset
  });
});

app.get('/api/history/:id', (req, res) => {
  const id = parseInt(req.params.id);
  const historyEntry = taskHistory.find(entry => entry.id === id);
  
  if (!historyEntry) {
    return res.status(404).json({ error: 'History entry not found' });
  }
  
  res.json(historyEntry);
});

io.on('connection', (socket) => {
  console.log('Client connected');
  socket.emit('gridUpdate', { grid });
  socket.emit('historyUpdated', { history: taskHistory.slice(0, 10) });
  
  socket.on('disconnect', () => {
    console.log('Client disconnected');
  });
});

const PORT = process.env.PORT || 3030;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
