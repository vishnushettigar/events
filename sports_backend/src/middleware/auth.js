import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';

const prisma = new PrismaClient();

// Debug output (tokens, users) only outside production
const debug = (...args) => { if (process.env.NODE_ENV !== 'production') console.log(...args); };

// JWT verification
function verifyToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

// Middleware to authenticate the user
function authenticate(req, res, next) {
  debug('authenticate middleware called for path:', req.path);
  debug('Authorization header:', req.headers.authorization);
  
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) {
    debug('No token provided');
    return res.status(401).json({ error: 'No token provided' });
  }
  try {
    const decoded = verifyToken(token);
    debug('Token decoded successfully:', decoded);
    req.user = decoded;
    next();
  } catch (error) {
    debug('Token verification failed:', error.message);
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// Middleware to check if the user has the required role
function requireRole(role) {
  return (req, res, next) => {
    debug('requireRole middleware called with role:', role);
    debug('User from request:', req.user);
    
    // Map role names to role IDs
    const roleMap = {
      'VIEWER': 4,
      'TEMPLE_ADMIN': 2,
      'STAFF': 3,
      'PARTICIPANT': 1,
      'ADMIN': 5,
      'GROUND_STAFF': 6
    };

    // Get the role ID(s) (either from the map or use the number directly)
    let requiredRoleIds;
    if (Array.isArray(role)) {
      // If role is an array, convert string names to role IDs or use numbers directly
      requiredRoleIds = role.map(r => typeof r === 'string' ? (roleMap[r] || r) : r);
    } else if (typeof role === 'string') {
      // If role is a string, map it to role ID
      const roleId = roleMap[role];
      if (!roleId) {
        debug('Invalid role specified:', role);
        return res.status(403).json({ error: 'Invalid role specified' });
      }
      requiredRoleIds = [roleId];
    } else {
      // If role is a number, use it directly
      requiredRoleIds = [role];
    }

    debug('Required role IDs:', requiredRoleIds);
    debug('User role:', req.user.role);
    debug('Role check result:', requiredRoleIds.includes(req.user.role));

    // Check if user has any of the required roles
    if (!requiredRoleIds.includes(req.user.role)) {
      debug('Access denied: User role', req.user.role, 'not in required roles', requiredRoleIds);
      return res.status(403).json({ error: 'Unauthorized' });
    }
    debug('Access granted for role check');
    next();
  };
}

export {
  authenticate,
  requireRole
}; 