# Streamlit Fallback

The Chrome extension is the primary deliverable. This Streamlit app exists so the demo still ships if LinkedIn drifts the DOM between Saturday and Sunday — same prompts, same scoring logic, manual JSON paste instead of in-browser orchestration.

## Run

From the `streamlit/` subdirectory:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
streamlit run app.py
```

The app reads `ANTHROPIC_API_KEY` from `../.env` at the repo root (via `python-dotenv`).

## Use the bookmarklet

1. Open `bookmarklet.js`, copy the entire `javascript:` line
2. In Chrome, create a new bookmark with that line as the URL
3. Open a LinkedIn post in your logged-in session, scroll to load all comments
4. Click the bookmarklet → it copies a JSON array of engagers to your clipboard
5. Paste the JSON into the Streamlit textarea, click "Score & Rank"

## Profile enrichment (manual)

The bookmarklet only captures post-page commenter data. To enrich a single engager with `headline`, `about`, and `activity_posts`, run this in the DevTools console on their profile page:

```js
function sectionByHeading(text){
  const sections=document.querySelectorAll('section');
  for(const s of sections){const h=s.querySelector('h2');if(h?.innerText?.toLowerCase().includes(text.toLowerCase()))return s;}
  return null;
}
function extractProfile(){
  let topCard=null;
  for(const s of document.querySelectorAll('section')){if(s.querySelector('[id="person-medium"]')){topCard=s;break;}}
  const name=topCard?.querySelector('h1, h2')?.innerText?.trim()||null;
  const about=sectionByHeading('About')?.innerText?.replace(/^About\s*/i,'').trim()||null;
  const actSection=sectionByHeading('Activity');
  const activity_posts=[];
  if(actSection){
    const items=actSection.querySelectorAll('li');
    [...items].slice(0,3).forEach(item=>activity_posts.push(item.innerText.replace(/\n+/g,' | ').trim()));
  }
  let headline=null;
  if(activity_posts[0]){
    const segments=activity_posts[0].split('|').map(s=>s.trim()).filter(s=>s);
    headline=segments.find(s=>s.length>10&&s!==name&&!/^(\d+[dwmoy]\s)|(•)|(reposted)/i.test(s))||null;
  }
  return{name,headline,about,activity_posts};
}
copy(JSON.stringify(extractProfile(),null,2));
```

Then merge those fields into the corresponding engager object in your JSON.

## Fixtures

Click "Load demo fixtures" in the sidebar to populate the textarea with `docs/demo-fixtures.json` — useful for verifying the prompt without touching LinkedIn.
