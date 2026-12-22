'use strict';
const config = require('./config');
const { randomToken } = require('./blockchain/crypto');

class SessionStore {
  constructor(ttl = config.TOKEN_TTL_MS) {
    this.ttl = ttl;
    this.sessions = new Map(); // token -> { participantId, expires }
  }

  create(participantId) {
    const token = randomToken();
    this.sessions.set(token, { participantId, expires: Date.now() + this.ttl });
    return token;
  }

  resolve(token) {
    const s = token && this.sessions.get(token);
    if (!s) return null;
    if (s.expires < Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    return s.participantId;
  }

  destroy(token) {
    this.sessions.delete(token);
  }
}

function bearer(req) {
  const h = req.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

/** Express middleware: require a logged-in participant (optionally with given roles). */
function requireAuth(sessions, service, roles = null) {
  return (req, res, next) => {
    const id = sessions.resolve(bearer(req));
    const participant = id && service.state.participants.get(id);
    if (!participant) return res.status(401).json({ error: 'Please sign in' });
    if (roles && !roles.includes(participant.role)) {
      return res.status(403).json({ error: `Only ${roles.join(' / ').toLowerCase()} accounts can do this` });
    }
    req.participant = participant;
    next();
  };
}

module.exports = { SessionStore, requireAuth, bearer };
