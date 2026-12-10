import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import swaggerUi from 'swagger-ui-express';
import swaggerSpec from './config/swagger.js';
import dotenv from 'dotenv';
import { generalLimiter } from './middleware/rateLimiter.js';
import userRoutes from './routes/userRoutes.js';
import eventRoutes from './routes/eventRoutes.js';
import eventManagementRoutes from './routes/eventManagementRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import systemRoutes from './routes/systemRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import viewerRoutes from './routes/viewerRoutes.js';
import publicRoutes from './routes/publicRoutes.js';

dotenv.config();

const isProd = process.env.NODE_ENV === 'production';
if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set; refusing to start.');
  process.exit(1);
}

const app = express();
// Behind nginx: use X-Forwarded-For so rate limiting is per client IP, not per proxy
app.set('trust proxy', 1);
const PORT = process.env.PORT || 4000;

app.use(express.json());

// CORS configuration for ngrok and other origins
const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);
    
    const allowedOrigins = [
      'https://app.shettigarevents.com',
      'https://www.shettigarevents.com',
      'https://shettigarevents.com',
      ...(isProd ? [] : [
        'http://localhost',
        'http://localhost:80',
        'http://localhost:3000',
        'http://localhost:5173',
        'http://127.0.0.1',
        'http://127.0.0.1:5173',
        /^https:\/\/.*\.ngrok-free\.app$/,
        /^http:\/\/192\.168\.\d+\.\d+:\d+$/,
      ]),
    ];
    
    // Check if origin matches any allowed pattern
    const isAllowed = allowedOrigins.some(allowedOrigin => {
      if (typeof allowedOrigin === 'string') {
        return origin === allowedOrigin;
      } else if (allowedOrigin instanceof RegExp) {
        return allowedOrigin.test(origin);
      }
      return false;
    });
    
    if (isAllowed) {
      callback(null, true);
    } else {
      console.log('CORS blocked origin:', origin);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  optionsSuccessStatus: 200
};

// Public read-only endpoints: mounted before the restricted CORS below; they set their own open CORS
app.use('/api/public', publicRoutes);

app.use(cors(corsOptions));
app.use(helmet());
app.use(morgan(isProd ? 'combined' : 'dev'));

// Apply general rate limiting to all routes
// app.use(generalLimiter); // Disabled for testing

// Swagger UI
// API docs are disabled in production
if (!isProd) {
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

app.use('/api/users', userRoutes);
app.use('/api/events', eventRoutes);
app.use('/api/event-management', eventManagementRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/viewer', viewerRoutes);

app.get('/', (req, res) => {
  res.json({ message: 'Sports Event Backend is running!' });
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  if (!isProd) console.log(`API Documentation available at http://localhost:${PORT}/api-docs`);
}); 