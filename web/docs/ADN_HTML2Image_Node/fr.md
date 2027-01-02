# HTML to Image (ADN)

**ID du Node :** `ADN_HTML_2_Image`  
**Catégorie :** `ADN/image io`

## Présentation

Un node de rendu et de composition qui convertit du code HTML/CSS en une image transparente via Chromium sans tête (*headless*), remplace dynamiquement les placeholders `${TEXTx}` à partir de variables clé-valeur et de métadonnées JSON, puis superpose le résultat sur une image de base optionnelle. L'image composée finale est fournie à la fois sous forme de tenseur ComfyUI standard et intégrée en PNG encodé en Base64 dans la sortie `metadata_json` mise à jour.

## Entrées

### Requises

| Paramètre   | Type     | Description                                                                                                                                                                                                                                        |
|:----------- |:-------- |:-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `variables` | `STRING` | Paires clé-valeur multilignes (`CLÉ=VALEUR`) utilisées pour remplacer les placeholders `${CLÉ}` dans le modèle HTML (ex. : `TEXT1=ADN RECORDS`, `TEXT8=[description]` où `[description]` correspond à une métadonnée de l'entrée `metadata_json`). |
| `html`      | `STRING` | Le code source HTML/CSS brut à générer (par défaut, une grille de pochette d'album 3x3 chargée depuis `template.html`).                                                                                                                            |

### Optionnelles

| Paramètre       | Type     | Description                                                                                                                                                                                                                   |
|:--------------- |:-------- |:----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image`         | `IMAGE`  | Tenseur d'image d'arrière-plan sur lequel superposer le rendu HTML. Prioritaire sur toute image stockée dans `metadata_json`.                                                                                                 |
| `metadata_json` | `STRING` | Chaîne de métadonnées JSON existante (ex. : provenant d'**Image Loader (ADN)** ou **Metadata Builder (ADN)**) utilisée à la fois comme source de secours pour l'image d'arrière-plan et pour résoudre les références `[clé]`. |

## Sorties

| Sortie          | Type     | Description                                                                                                        |
|:--------------- |:-------- |:------------------------------------------------------------------------------------------------------------------ |
| `image`         | `IMAGE`  | L'image générée à partir du HTML, ou le résultat composé si une image de base a été fournie.                       |
| `metadata_json` | `STRING` | La chaîne JSON mise à jour contenant l'image composée finale stockée sous la clé `"image"` (PNG encodé en Base64). |

## Comportement et Compatibilité

* **Priorité de l'image d'arrière-plan et dimensions du canevas :**
  * Utilise en priorité l'entrée tenseur `image` si elle est connectée ; sinon, se rabat sur le décodage de `metadata_json["image"]` (Base64).
  * Adapte automatiquement les dimensions de la fenêtre de rendu HTML à la taille de l'image de base, ou utilise `1024x1024` par défaut lorsqu'aucune image n'est fournie.
* **Substitution des placeholders et recherche JSON dynamique :**
  * Remplace les balises `${CLÉ}` dans le HTML par leur entrée `CLÉ=VALEUR` correspondante dans `variables`.
  * Encadrer une valeur entre crochets (ex. : `TEXT8=[description]`) récupère dynamiquement la clé correspondante depuis `metadata_json`.
  * Prend en charge les sauts de ligne explicites via `\n` (convertis en `<br>`), ignore les lignes commençant par `#` et supprime tous les placeholders `${TEXTx}` non mappés afin qu'aucune balise brute n'apparaisse sur l'image finale.
* **Modèle de pochette d'album 3x3 par défaut (`template.html`) :**
  * Fournit 9 zones de grille CSS stylisées individuellement (`#text1` à `#text9`) couvrant les alignements haut/milieu/bas et gauche/centre/droite, avec des marges globales extérieures, un cadre intérieur et un retour à la ligne automatique.
* **Exécution sans tête (*headless*) sous Linux et Docker :**
  * Exécute Chromium via Playwright dans un thread de travail isolé avec les options `--no-sandbox` et `--single-process` pour éviter les conflits avec la boucle événementielle `asyncio` et les restrictions des conteneurs.
