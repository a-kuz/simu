# Collaborative AI Drawing Simulation

A browser application where multiple AI agents (LLM) work together to create a single image. Each agent manages its own section of 20x15 cells on a shared canvas of 100x75.

## Installation and Setup

1. Install dependencies:
```bash
npm install
```

2. Create a `.env` file and add your OpenAI API key:
```bash
OPENAI_API_KEY=your_openai_api_key_here
```

3. Start the application:
```bash
npm start
```

4. Open your browser and navigate to `http://localhost:3030`

## How It Works

- The field is divided into 20 sections (5x4 grid)
- Each section is 20x15 pixels in size
- The user enters a task (e.g., "draw a house", "create an abstract pattern")
- Each AI agent receives the task and information about its section
- AI agents work in parallel, creating their part of the overall image
- Results are displayed in real-time

## Features

- Uses OpenAI GPT-4 for pattern generation
- Real-time updates via WebSocket
- Visual indication of the work process for each section
- Fallback system for API errors
- Responsive interface

## Technologies

- Backend: Node.js, Express, Socket.IO
- Frontend: Vanilla JavaScript, CSS Grid
- AI: OpenAI GPT-4 API
- Real-time: WebSocket connections
