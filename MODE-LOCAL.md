# Mode local : le site sans base en ligne

Le site peut tourner entièrement sur ce PC, sans projet Supabase. Toutes les données du compte (comptes IBKR, relevés, séries, positions, réglages, portfolios et backtests enregistrés) sont alors dans le dossier du moteur, sous-dossier `db`. Les résultats de backtest, les relevés CSV et la copie des configurations y étaient déjà.

Le dossier du moteur, par défaut : `%LOCALAPPDATA%\MomentumBacktester\engine`.

## Comment ça marche

- **En ligne** (Supabase configuré) : dès que le moteur local tourne, le site copie toutes les tables du compte dans `db\<compte>\<table>.json`. Il refait la copie toutes les 5 minutes tant que le moteur répond. La page **Stockage** montre la dernière copie, avec le bouton **Copier maintenant**.
- **En local** (aucune variable Supabase) : le site lit et écrit dans ces fichiers par l'intermédiaire du moteur. Il n'y a pas de connexion à faire : le site s'ouvre directement sur ton compte. Il n'accepte que cet ordinateur (`localhost`) ; `IBKR_LOCAL_ALLOW_LAN=1` l'ouvre au réseau de la maison.
- Le moteur doit tourner : `python run_all.py` lance le moteur et le site ensemble.

## 1. Avant de supprimer le projet Supabase

1. Récupère le code à jour (`git pull`), puis relance `python run_all.py`. Le moteur doit être en version 11 ou plus pour avoir la base locale.
2. Ouvre le site **encore branché sur Supabase**, connecté à ton compte.
3. Va dans **Stockage**, carte « Base locale », et clique **Copier maintenant**.
4. Vérifie les nombres. Au 17 décembre 2026, le compte avait : 7 comptes IBKR, 2 relevés, 5 portfolios et 114 backtests enregistrés.

Ne supprime le projet qu'une fois cette copie faite et vérifiée.

## 2. Passer en mode local

Dans `.env.local`, mets en commentaire les variables Supabase (ajoute `#` devant) et ajoute les deux lignes du compte :

```
# NEXT_PUBLIC_SUPABASE_URL=...
# NEXT_PUBLIC_SUPABASE_ANON_KEY=...
# DATABASE_URL=...
NEXT_PUBLIC_IBKR_LOCAL_USER_ID=117980c8-88a7-4c38-8e50-d0de81574787
NEXT_PUBLIC_IBKR_LOCAL_EMAIL=voilanicolas@gmail.com
```

Relance `python run_all.py` et ouvre http://localhost:3000.

L'identifiant est celui du compte en ligne. Il le reste, pour que les dossiers `db`, `backtests`, `ibkr` et `configs` correspondent. S'il n'y a qu'un seul compte dans `db`, la ligne `NEXT_PUBLIC_IBKR_LOCAL_USER_ID` est même facultative.

Ce qui ne marche pas sans base en ligne :
- les pages d'administration ;
- le stockage en ligne des résultats (tout reste dans le dossier, comme pour un compte « léger ») ;
- l'inscription d'autres personnes.

## 3. Rebrancher un projet Supabase neuf

1. Crée le projet sur supabase.com, région Canada (Central).
2. Dans `.env.local`, remets les variables du **nouveau** projet :
   - `NEXT_PUBLIC_SUPABASE_URL` et `NEXT_PUBLIC_SUPABASE_ANON_KEY` (Project Settings › API) ;
   - `DATABASE_URL` : bouton Connect › **Session pooler**, port 5432, avec le mot de passe de la base.
   Garde pour l'instant `NEXT_PUBLIC_IBKR_LOCAL_USER_ID`.
3. Dans Supabase › Authentication › Providers, active **Email**. Dans URL Configuration, ajoute l'adresse du site (voir le README).
4. Lance `npm run dev` et inscris-toi sur le site avec ton courriel (le script a besoin que le compte existe).
5. Lance l'envoi, d'abord à l'essai, puis pour de vrai :
   ```
   node scripts/reconnecter-supabase.mjs --courriel voilanicolas@gmail.com --essai
   node scripts/reconnecter-supabase.mjs --courriel voilanicolas@gmail.com
   ```
   Le script crée toutes les tables, fonctions et règles (les 4 fichiers de `supabase/`). Il renvoie chaque table du dossier local, rattachée à ton nouveau compte, puis renomme les sous-dossiers du dossier local au nom de ce nouveau compte.
6. Retire `NEXT_PUBLIC_IBKR_LOCAL_USER_ID` et `NEXT_PUBLIC_IBKR_LOCAL_EMAIL` de `.env.local`, puis relance. Le site est de nouveau en ligne, et la copie locale reprend toute seule.

Pour le site sur Vercel : mets les mêmes variables Supabase dans Vercel › Settings › Environment Variables, puis redéploie.
