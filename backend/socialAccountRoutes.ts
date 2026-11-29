import type { Express, RequestHandler } from 'express';
import { isSocialId } from '../services/socialMedia.js';

// Only the workspace label is editable; provider IDs must come from verified login.
export function registerAccountEditRoutes(app: Express, auth: RequestHandler[], db: any) {
  app.put('/api/social/accounts/:id', ...auth, async (req, res) => {
    const name = req.body?.name;
    if (!isSocialId(req.params.id) || typeof name !== 'string' || !name.trim() || name.length > 100 || Object.keys(req.body).some(key => key !== 'name')) {
      return void res.status(400).json({ error: 'Enter an account name up to 100 characters. To change the destination ID, disconnect it and add the correct account through sign-in.' });
    }
    try {
      const result = await db.from('social_accounts').update({ name: name.trim() }).eq('id', req.params.id).eq('owner_uid', res.locals.user.uid).select('id,platform,name,external_id,username,active').single();
      if (result.error || !result.data) throw new Error();
      res.json(result.data);
    } catch { res.status(400).json({ error: 'Could not update this account. Refresh and try again.' }); }
  });
}
