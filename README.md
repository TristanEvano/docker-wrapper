# docker-wrapper

Mod Claude Code : une ligne au-dessus du prompt qui indique si les services docker compose du projet tournent.

![docker-wrapper : redémarrer un service, en arrêter un puis le redémarrer, avec des services fictifs](assets/docker-wrapper.gif)

- Tout tourne : `docker ✓ web ↻ ■ · worker ↻ ■ · db ↻ ■`, en discret. Chaque service a ses boutons : ↻ le redémarre
  (`docker compose restart`), ■ l'arrête (`docker compose stop`).
- Un service est arrêté : la ligne passe en rouge et le service propose ▶, qui le démarre (`docker compose up -d`) ;
  avec plusieurs services arrêtés, **Démarrer** les relance tous.
- **Mettre à jour** télécharge les images des services surveillés (`docker compose pull`), puis recrée ceux dont
  l'image a changé et démarre ceux qui sont arrêtés (`docker compose up -d`).
- Un service de l'option « Services surveillés » que le fichier compose ne déclare pas (renommé, par exemple) est
  signalé à part, `php : absent du fichier compose`, sans bouton.
- Avant un `git commit` ou un `git push` de la session, l'état est revérifié ; si un service manque, une notification
  prévient que les hooks git qui l'utilisent (lint, analyse statique, tests lancés dans un conteneur) vont échouer.
  La commande n'est pas interceptée : sa sortie en direct et le passage en arrière-plan (ctrl+b) restent disponibles.

Le mod vérifie toutes les 30 secondes et ne consomme aucun token.

## Où il s'active

Dans une session ouverte dans un dépôt qui contient un fichier compose (`docker-compose.yml`, `compose.yaml`…), ou
dans un worktree `.claude/worktrees/<nom>` de ce dépôt. Ailleurs, il n'interroge pas Docker et n'affiche rien.

## Prérequis

`docker` et `docker compose` accessibles sans `sudo` par l'utilisateur qui lance Claude Code.

## Installation

Depuis la marketplace [claude-mods](https://github.com/TristanEvano/claude-mods) (dépôts privés : votre compte GitHub
doit y avoir accès) :

```bash
claude plugin marketplace add https://github.com/TristanEvano/claude-mods
claude plugin install docker-wrapper@claude-mods --scope user
```

## Options (`/config`, ou à l'installation)

| Option | Défaut | Rôle |
|---|---|---|
| Services surveillés | vide | services docker compose, séparés par des virgules (ex. `web, db`) ; vide : tous les services du fichier compose |
| Dossier du projet | vide | chemin absolu du dossier du fichier compose ; vide : le dépôt de la session |
| Nom du projet compose | vide | vide : le nom du dossier, comme docker compose par défaut |

### Options d'un dépôt

Pour changer des options dans un seul dépôt, écrivez-les dans `.git/claude-mods/docker-wrapper.json` de son clone
(jamais versionné, commun au clone et à ses worktrees) : clés `services`, `projectDir`, `composeProject`, valeurs en
texte comme dans `/config`. Une option absente du fichier garde sa valeur globale ; un fichier illisible est ignoré.
Lu au démarrage de la session.

```json
{ "services": "frankenphp, build, test" }
```

## Développement

```bash
claude plugin validate .
claude plugin test .
```
