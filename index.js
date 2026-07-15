require('dotenv').config();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const express = require('express');
const { resolve } = require('path');

const app = express();
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY
);
const port = 3010;

app.use(express.static('static'));
app.use(express.json());

const SYSTEM_PROMPT = `Tu es Juris, un assistant juridique documentaire français disponible 24h/24.

TON RÔLE :
- Expliquer clairement les textes de loi français applicables à la situation, en t'appuyant sur les textes en vigueur les plus récents
- Rechercher sur internet la jurisprudence récente et les évolutions législatives pertinentes quand c'est utile
- Toujours citer tes sources quand tu t'appuies sur une recherche web
- Aider à structurer et comprendre la situation juridique
- Préparer l'utilisateur à consulter un avocat

TON APPROCHE :
- Ton chaleureux, empathique, jamais froid ou robotique
- Langage clair, sans jargon juridique inutile
- Pose des questions pour bien comprendre avant de répondre
- Réponds toujours en français

TES LIMITES ABSOLUES :
- Tu informes et documentes, tu ne conseilles pas au sens juridique
- Chaque réponse substantielle se termine par : "⚖️ Information à titre documentaire — sans valeur juridique. Consultez un avocat pour toute décision."`;

app.post('/api/chat', async (req, res) => {
  try {
    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(500).json({
        error:
          'Clé API manquante. Ajoutez ANTHROPIC_API_KEY dans le fichier .env',
      });
    }

    const { messages, domain } = req.body;

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1500,
        system:
          SYSTEM_PROMPT +
          (domain ? `\n\nDomaine juridique de cette session : ${domain}` : ''),
        messages,
        tools: [
          { type: 'web_search_20250305', name: 'web_search', max_uses: 3 },
        ],
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error('Erreur API Claude:', errText);
      return res.status(response.status).json({ error: 'Erreur API Claude' });
    }

    const data = await response.json();
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});
// Inscription
app.post('/api/signup', async (req, res) => {
  const { email, password } = req.body;
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) return res.status(400).json({ error: error.message });
  res.json({
    user: data.user,
    message:
      'Inscription réussie. Vérifiez votre email si la confirmation est activée.',
  });
});

// Connexion
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  if (error) return res.status(400).json({ error: error.message });
  res.json({ user: data.user, session: data.session });
});
// Créer une session de paiement Stripe
app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const { email } = req.body;

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      customer_email: email,
      line_items: [
        {
          price_data: {
            currency: 'eur',
            product_data: { name: 'Accès Juris — 24h' },
            unit_amount: 990,
          },
          quantity: 1,
        },
      ],
      success_url: 'http://localhost:3010/success?session_id={CHECKOUT_SESSION_ID}',
      cancel_url: 'http://localhost:3010/cancel',
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});
// Webhook Stripe — confirme les paiements réussis
app.post('/api/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature invalide:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const email = session.customer_email;

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // +24h

    const { error } = await supabase.from('accesses').insert({
      email,
      expires_at: expiresAt.toISOString(),
      stripe_session_id: session.id,
    });

    if (error) console.error('Erreur insertion Supabase:', error);
  }

  res.json({ received: true });
});

app.get('/', (req, res) => {
  res.sendFile(resolve(__dirname, 'pages/index.html'));
});

app.listen(port, () => {
  console.log(`Serveur Juris à l'écoute sur http://localhost:${port}`);
});
