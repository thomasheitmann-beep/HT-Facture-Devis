import React, { useState, useMemo, useEffect, useRef } from "react";
import { auth } from "./firebase.js";
import { ChevronLeft, ChevronRight, Camera, Download, Check, Trash2, Plus, X, AlertTriangle, Image as ImageIcon } from "lucide-react";

/* ---------------------------------------------------------------------- */
/* Onglets « TVA » (mensuelle, à l'encaissement) et « Frais réels »        */
/* ---------------------------------------------------------------------- */

const eur = (n) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(Number.isFinite(n) ? n : 0);
const fdate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d) ? "—" : d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
};
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  const n = parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const moisCourant = () => new Date().toISOString().slice(0, 7);
const decalerMois = (m, delta) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const libelleMois = (m) => {
  const [y, mo] = m.split("-").map(Number);
  const s = new Date(y, mo - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

function telecharger(blob, nom) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = nom;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function csv(lignes) {
  const cell = (v) => {
    const s = typeof v === "number" ? String(v).replace(".", ",") : String(v ?? "");
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\ufeff" + lignes.map((l) => l.map(cell).join(";")).join("\r\n");
}

const inputCls = "border border-slate-300 rounded-lg px-3 py-2 text-base sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400 bg-white w-full min-w-0";
const btnCls = "inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm transition-colors min-h-[40px]";
const btnPrimary = `${btnCls} bg-amber-500 hover:bg-amber-600 text-slate-900 font-semibold`;
const btnOutline = `${btnCls} bg-white hover:bg-slate-50 text-slate-700 border border-slate-300`;

function SelecteurMois({ mois, setMois }) {
  return (
    <div className="flex items-center gap-1">
      <button className={`${btnOutline} px-2`} onClick={() => setMois(decalerMois(mois, -1))} aria-label="Mois précédent"><ChevronLeft size={16} /></button>
      <input
        type="month"
        value={mois}
        onChange={(e) => e.target.value && setMois(e.target.value)}
        className="sr-only"
        id="sel-mois"
        aria-label="Choisir le mois"
      />
      <label htmlFor="sel-mois" className="font-semibold text-slate-800 px-2 min-w-[8.5rem] text-center cursor-pointer">{libelleMois(mois)}</label>
      <button className={`${btnOutline} px-2`} onClick={() => setMois(decalerMois(mois, 1))} aria-label="Mois suivant"><ChevronRight size={16} /></button>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Calcul de la TVA d'un mois                                              */
/* ---------------------------------------------------------------------- */

// Commande d'achat : date qui rend la TVA déductible (matériel = facture/livraison, prestation = règlement).
export { libelleMois, decalerMois, moisCourant };

export function dateTvaCommande(c) {
  return (c.natureTva === "Prestation" ? c.dateReglement : c.dateFactureFournisseur) || "";
}

export function calculerTvaMois({ mois, facturesList, commandesList, fraisList, settings, computeTotals, docTaux, clients = [], fournisseurs = [] }) {
  const nomClient = (id) => clients.find((c) => c.id === id)?.societe || "";
  const nomFourn = (id) => fournisseurs.find((f) => f.id === id)?.raisonSociale || "";

  // Un avoir émis sur une facture déjà encaissée régularise la TVA collectée (montants négatifs) le mois de son émission.
  const avoirs = facturesList.filter((f) => f.type === "Avoir" && ["Émise", "Payée"].includes(f.statut) && (f.dateEmission || "").startsWith(mois)
    && facturesList.find((o) => o.id === f.refFactureId)?.statut === "Payée");
  const encaissements = [...facturesList
    .filter((f) => f.type !== "Avoir" && f.statut === "Payée" && (f.datePaiement || "").startsWith(mois)), ...avoirs]
    .map((f) => {
      const t = computeTotals(f.lignes, f.remiseGlobale, docTaux(f, settings));
      return { id: f.id, numero: f.numero, tiers: nomClient(f.clientId), date: f.type === "Avoir" ? f.dateEmission : f.datePaiement, ht: r2(t.totalHT), tva: r2(t.tva), ttc: r2(t.ttc), taux: docTaux(f, settings), regime: f.regimeTva };
    });

  const commandes = [];
  const acompleter = [];
  commandesList.forEach((c) => {
    if (c.statut === "Brouillon" || c.statut === "Annulée") return;
    const t = computeTotals(c.lignes, c.remiseGlobale, docTaux(c, settings));
    const d = dateTvaCommande(c);
    const ligne = { id: c.id, numero: c.numero, tiers: nomFourn(c.fournisseurId), date: d, nature: c.natureTva || "Matériel", ht: r2(t.totalHT), tva: r2(t.tva), ttc: r2(t.ttc) };
    if (!d) {
      if (c.statut === "Reçue" && t.tva > 0) acompleter.push(ligne);
      return;
    }
    if (d.startsWith(mois)) commandes.push(ligne);
  });

  const frais = fraisList
    .filter((x) => (x.date || "").startsWith(mois) && x.tvaRecuperable !== false)
    .map((x) => ({ id: x.id, numero: x.categorie, tiers: x.fournisseur, date: x.date, ht: r2(x.ht), tva: r2(x.tva), ttc: r2(x.ttc) }));

  const parTaux = {};
  fraisList.filter((x) => (x.date || "").startsWith(mois) && x.tvaRecuperable !== false).forEach((x) =>
    ventilationFrais(x).forEach((l) => { if (l.tva > 0) parTaux[l.taux] = r2((parTaux[l.taux] || 0) + l.tva); }));
  const somme = (arr, k) => r2(arr.reduce((s, x) => s + (x[k] || 0), 0));
  const collectee = somme(encaissements, "tva");
  const deductible = r2(somme(commandes, "tva") + somme(frais, "tva"));
  return {
    encaissements, commandes, frais, acompleter,
    collectee, deductibleCommandes: somme(commandes, "tva"), deductibleFrais: somme(frais, "tva"), deductible,
    fraisParTaux: parTaux,
    resultat: r2(collectee - deductible),
    baseHT: somme(encaissements, "ht"),
  };
}

/* ---------------------------------------------------------------------- */
/* Onglet TVA                                                              */
/* ---------------------------------------------------------------------- */

export function TvaTab({ facturesList, commandesList, fraisList, settings, computeTotals, docTaux, clients, fournisseurs, tvaDecl, saveTvaDecl, moisInitial, renderExtra }) {
  const [mois, setMois] = useState(moisInitial || moisCourant());
  const r = useMemo(
    () => calculerTvaMois({ mois, facturesList, commandesList, fraisList, settings, computeTotals, docTaux, clients, fournisseurs }),
    [mois, facturesList, commandesList, fraisList, settings, computeTotals, docTaux, clients, fournisseurs]
  );
  const decl = tvaDecl[mois] || null;
  const aPayer = r.resultat >= 0;

  const marquer = () => saveTvaDecl({ ...tvaDecl, [mois]: { declaree: true, date: new Date().toISOString().slice(0, 10), montant: r.resultat } });
  const annulerDecl = () => { const c = { ...tvaDecl }; delete c[mois]; saveTvaDecl(c); };

  const exporter = () => {
    const l = [["Type", "Date", "Pièce", "Tiers / libellé", "HT", "TVA", "TTC"]];
    r.encaissements.forEach((x) => l.push(["TVA collectée (encaissement)", x.date, x.numero, x.tiers, x.ht, x.tva, x.ttc]));
    r.commandes.forEach((x) => l.push([`TVA déductible (commande ${x.nature.toLowerCase()})`, x.date, x.numero, x.tiers, x.ht, x.tva, x.ttc]));
    r.frais.forEach((x) => l.push(["TVA déductible (frais réel)", x.date, x.numero, x.tiers, x.ht, x.tva, x.ttc]));
    Object.entries(r.fraisParTaux).sort((a, b) => b[0] - a[0]).forEach(([t, v]) => l.push([`dont frais réels à ${String(t).replace(".", ",")} %`, "", "", "", "", v, ""]));
    l.push([]);
    l.push(["TVA collectée", "", "", "", "", r.collectee, ""]);
    l.push(["TVA déductible", "", "", "", "", r.deductible, ""]);
    l.push([aPayer ? "TVA à payer" : "Crédit de TVA", "", "", "", "", Math.abs(r.resultat), ""]);
    telecharger(new Blob([csv(l)], { type: "text/csv;charset=utf-8" }), `TVA_${mois}.csv`);
  };

  const Bloc = ({ titre, lignes, vide }) => (
    <div className="bg-white border border-slate-200 rounded-xl p-4 mb-4">
      <div className="font-semibold text-slate-800 mb-2">{titre}</div>
      {lignes.length === 0 ? (
        <div className="text-sm text-slate-400 py-2">{vide}</div>
      ) : (
        <div className="divide-y divide-slate-100">
          {lignes.map((x) => (
            <div key={x.id} className="py-2 flex items-start justify-between gap-3 text-sm">
              <div className="min-w-0">
                <div className="text-slate-800 truncate">{x.numero}{x.tiers ? ` · ${x.tiers}` : ""}</div>
                <div className="text-xs text-slate-400">{fdate(x.date)}{x.nature ? ` · ${x.nature}` : ""} · {eur(x.ttc)} TTC</div>
              </div>
              <div className="text-right whitespace-nowrap font-medium text-slate-800 tabular-nums">{eur(x.tva)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div>
      <div className="flex items-center justify-end flex-wrap gap-3 mb-4">
        <SelecteurMois mois={mois} setMois={setMois} />
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 mb-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-50 rounded-lg p-3">
            <div className="text-xs text-slate-500">TVA collectée (encaissée)</div>
            <div className="text-xl font-semibold text-slate-800 tabular-nums">{eur(r.collectee)}</div>
          </div>
          <div className="bg-slate-50 rounded-lg p-3">
            <div className="text-xs text-slate-500">TVA déductible</div>
            <div className="text-xl font-semibold text-slate-800 tabular-nums">{eur(r.deductible)}</div>
          </div>
        </div>
        <div className={`mt-3 rounded-lg p-3 flex items-center justify-between gap-3 ${aPayer ? "bg-amber-50 border border-amber-200" : "bg-emerald-50 border border-emerald-200"}`}>
          <span className="text-sm font-medium text-slate-700">{aPayer ? "TVA à payer" : "Crédit de TVA"}</span>
          <span className="text-2xl font-semibold text-slate-900 tabular-nums">{eur(Math.abs(r.resultat))}</span>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 flex-wrap">
          {decl?.declaree ? (
            <span className="text-sm text-emerald-700 flex items-center gap-1.5"><Check size={15} /> Déclarée le {fdate(decl.date)} ({eur(decl.montant)})</span>
          ) : (
            <span className="text-sm text-slate-500">Déclaration du mois à déposer le mois suivant (date limite à vérifier sur impots.gouv.fr).</span>
          )}
          <div className="flex gap-2">
            {decl?.declaree ? (
              <button className={btnOutline} onClick={annulerDecl}>Annuler « déclarée »</button>
            ) : (
              <button className={btnPrimary} onClick={marquer}><Check size={15} /> Marquer comme déclarée</button>
            )}
            <button className={btnOutline} onClick={exporter}><Download size={15} /> Export CSV</button>
          </div>
        </div>
      </div>

      {r.acompleter.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4 text-sm text-amber-900 flex gap-2">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <div>
            {r.acompleter.length} commande{r.acompleter.length > 1 ? "s" : ""} reçue{r.acompleter.length > 1 ? "s" : ""} sans date de facture fournisseur ou de règlement : sa TVA n'est pas comptée.
            <div className="text-xs mt-1">{r.acompleter.map((x) => x.numero).join(", ")}</div>
          </div>
        </div>
      )}

      {renderExtra && renderExtra(mois, r)}

      <Bloc titre="TVA collectée : factures encaissées dans le mois" lignes={r.encaissements} vide="Aucune facture payée ce mois-ci." />
      <Bloc titre="TVA déductible : commandes d'achat" lignes={r.commandes} vide="Aucune commande ce mois-ci (renseigner la date de facture fournisseur ou de règlement)." />
      <Bloc titre="TVA déductible : frais réels" lignes={r.frais} vide="Aucun frais saisi ce mois-ci." />
      {Object.keys(r.fraisParTaux).length > 0 && (
        <div className="-mt-2 mb-4 px-1 text-xs text-slate-500">
          Frais réels par taux : {Object.entries(r.fraisParTaux).sort((a, b) => b[0] - a[0]).map(([t, v]) => `${String(t).replace(".", ",")} % : ${eur(v)}`).join(" · ")}
        </div>
      )}
      <p className="text-xs text-slate-400">Calcul indicatif à faire valider par ton comptable. Seules les factures au taux normal génèrent de la TVA : autoliquidation et exonération sont à 0.</p>
    </div>
  );
}

/* ---------------------------------------------------------------------- */
/* Onglet Frais réels                                                      */
/* ---------------------------------------------------------------------- */

function lireBase64(fichier) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(new Error("Fichier illisible."));
    r.readAsDataURL(fichier);
  });
}

const CATEGORIES = [
  "Carburant", "Péages", "Entretien véhicule", "Outillage", "Matériel", "EPI / vêtements de travail", "Fournitures",
  "Hébergement", "Repas", "Cadeaux clients", "Invitations / réceptions", "Formation", "Documentation",
  "Téléphone / internet", "Logiciels / abonnements", "Assurances", "Frais bancaires", "Autre",
];
// Catégories dont la TVA demande une vérification particulière (plafonds, justification des invités…).
const CATEGORIES_BENEFICIAIRES = ["Cadeaux clients", "Invitations / réceptions"];
const CATEGORIES_TVA_A_VERIFIER = ["Cadeaux clients", "Invitations / réceptions", "Repas", "Hébergement"];

function redimensionner(fichier, maxCote, qualite) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(fichier);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, maxCote / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", qualite).split(",")[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Photo illisible.")); };
    img.src = url;
  });
}

const TAUX = [
  { k: "20", t: 20, label: "20 %" },
  { k: "10", t: 10, label: "10 %" },
  { k: "55", t: 5.5, label: "5,5 %" },
];

const CHAMPS_LECTURE = [
  { key: "fournisseur", label: "Nom du fournisseur / commerçant" },
  { key: "date", label: "Date de la facture ou du ticket, au format AAAA-MM-JJ" },
  { key: "ht20", label: "Base hors taxes soumise à la TVA à 20 % (omettre si aucune)" },
  { key: "tva20", label: "Montant de TVA à 20 % (omettre si aucune)" },
  { key: "ht10", label: "Base hors taxes soumise à la TVA à 10 % (omettre si aucune)" },
  { key: "tva10", label: "Montant de TVA à 10 % (omettre si aucune)" },
  { key: "ht55", label: "Base hors taxes soumise à la TVA à 5,5 % (omettre si aucune)" },
  { key: "tva55", label: "Montant de TVA à 5,5 % (omettre si aucune)" },
  { key: "ht0", label: "Montant hors taxes sans TVA (0 %), omettre si aucun" },
  { key: "ttc", label: "Total TTC payé en euros" },
  { key: "categorie", label: "Catégorie de la dépense", options: CATEGORIES },
];
const champsLecture = (cats) => CHAMPS_LECTURE.map((c) => (c.key === "categorie" ? { ...c, options: cats } : c));

const CLES_MONTANTS = ["ht20", "tva20", "ht10", "tva10", "ht55", "tva55", "ht0"];
const BENEF_VIDE = { clientId: "", prenom: "", nom: "", societe: "" };
const benefRempli = (b) => Boolean((b.prenom || "").trim() || (b.nom || "").trim() || (b.societe || "").trim());
const libelleBenef = (b) => { const pn = `${(b.prenom || "").trim()} ${(b.nom || "").trim()}`.trim(); const so = (b.societe || "").trim(); return pn && so ? `${pn} (${so})` : pn || so; };
// Contacts proposés pour un client : contact principal + autres contacts de la fiche.
function contactsDuClient(c) {
  if (!c) return [];
  const noms = [c.contact, ...((c.contacts || []).map((x) => x.nom))].map((x) => String(x || "").trim()).filter(Boolean);
  return [...new Set(noms)];
}
const decoupeNom = (full) => { const m = String(full || "").trim().split(/\s+/); return m.length > 1 ? { prenom: m[0], nom: m.slice(1).join(" ") } : { prenom: "", nom: m[0] || "" }; };
const VIDE = { benefs: [{ ...BENEF_VIDE }], devisId: "", fournisseur: "", date: "", ht20: "", tva20: "", ht10: "", tva10: "", ht55: "", tva55: "", ht0: "", categorie: "Autre", tvaRecuperable: true };

// Totaux HT / TVA / TTC d'après la ventilation saisie.
function totauxChamps(c) {
  const ht = r2(TAUX.reduce((s, x) => s + num(c["ht" + x.k]), 0) + num(c.ht0));
  const tva = r2(TAUX.reduce((s, x) => s + num(c["tva" + x.k]), 0));
  return { ht, tva, ttc: r2(ht + tva) };
}
// Ventilation enregistrée d'un frais (anciens frais sans ventilation : taux déduit du rapport TVA / HT).
export function ventilationFrais(x) {
  if (Array.isArray(x.ventil) && x.ventil.length) return x.ventil;
  const ht = num(x.ht), tva = num(x.tva);
  if (tva <= 0 || ht <= 0) return ht > 0 || num(x.ttc) > 0 ? [{ taux: 0, ht: ht || num(x.ttc), tva: 0 }] : [];
  const ratio = (tva / ht) * 100;
  const proche = [20, 10, 5.5].reduce((m, t) => (Math.abs(t - ratio) < Math.abs(m - ratio) ? t : m), 20);
  return [{ taux: proche, ht, tva }];
}
const champsDepuisVentil = (x) => {
  const c = { benefs: Array.isArray(x.benefs) && x.benefs.length ? x.benefs.map((b) => ({ ...BENEF_VIDE, ...b })) : (x.beneficiaires || []).length ? x.beneficiaires.map((id, i) => ({ ...BENEF_VIDE, clientId: id, societe: (x.beneficiairesNoms || [])[i] || "" })) : [{ ...BENEF_VIDE }], devisId: x.devisId || "", fournisseur: x.fournisseur || "", date: x.date, categorie: x.categorie, tvaRecuperable: x.tvaRecuperable !== false, ht20: "", tva20: "", ht10: "", tva10: "", ht55: "", tva55: "", ht0: "" };
  ventilationFrais(x).forEach((l) => {
    const k = l.taux === 20 ? "20" : l.taux === 10 ? "10" : l.taux === 5.5 ? "55" : null;
    if (k) { c["ht" + k] = String(l.ht); c["tva" + k] = String(l.tva); } else c.ht0 = String(l.ht);
  });
  return c;
};

export function FraisTab({ fraisList, saveFrais, loadPhoto, savePhoto, deletePhoto, devisList = [], clients = [] }) {
  const affaires = [...devisList].sort((a, b) => String(b.date || "").localeCompare(String(a.date || ""))).map((d) => ({ id: d.id, label: `${d.numero} · ${clients.find((c) => c.id === d.clientId)?.societe || "sans client"}` }));
  const libAffaire = (id) => affaires.find((a) => a.id === id)?.label || "";
  const [mois, setMois] = useState(moisCourant());
  const [brouillon, setBrouillon] = useState(null); // { champs, photo (base64), incertains, id? }
  const [lecture, setLecture] = useState(false);
  const [erreur, setErreur] = useState("");
  const [nouvCat, setNouvCat] = useState(false);
  const toutesCategories = useMemo(() => {
    const perso = [...new Set(fraisList.map((x) => x.categorie).filter((c) => c && !CATEGORIES.includes(c)))].sort((a, b) => a.localeCompare(b, "fr"));
    return [...CATEGORIES.filter((c) => c !== "Autre"), ...perso, "Autre"];
  }, [fraisList]);
  const [vue, setVue] = useState(null); // { src } photo affichée
  const fichier = useRef(null);

  const duMois = useMemo(() => fraisList.filter((x) => (x.date || "").startsWith(mois)).sort((a, b) => (a.date || "").localeCompare(b.date || "")), [fraisList, mois]);
  const totalTtc = r2(duMois.reduce((s, x) => s + num(x.ttc), 0));
  const totalTva = r2(duMois.filter((x) => x.tvaRecuperable !== false).reduce((s, x) => s + num(x.tva), 0));

  const lirePhoto = async (f) => {
    if (!f) return;
    setErreur(""); setLecture(true);
    try {
      const estPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name || "");
      let pourIA, pourStock = null, typeFichier = "image";
      if (estPdf) {
        if (f.size > 3 * 1024 * 1024) throw new Error("PDF trop lourd (3 Mo maximum). Prends-le en photo ou réduis sa taille.");
        pourIA = await lireBase64(f);
        typeFichier = "pdf";
        // Conservé avec le frais seulement s'il est assez léger pour la base (1 Mo par enregistrement).
        pourStock = pourIA.length < 900000 ? pourIA : null;
      } else {
        [pourIA, pourStock] = await Promise.all([redimensionner(f, 1800, 0.8), redimensionner(f, 1100, 0.6)]);
      }
      const jeton = await auth.currentUser?.getIdToken();
      let champs = { ...VIDE, date: new Date().toISOString().slice(0, 10) };
      let incertains = [];
      try {
        const rep = await fetch("/api/lire-facture", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${jeton || ""}` },
          body: JSON.stringify({ image: pourIA, mediaType: estPdf ? "application/pdf" : "image/jpeg", champs: champsLecture(toutesCategories) }),
        });
        const j = await rep.json().catch(() => ({}));
        if (!rep.ok) throw new Error(j.erreur || `Erreur ${rep.status}`);
        const v = j.valeurs || {};
        champs = {
          ...champs,
          fournisseur: v.fournisseur || "",
          date: /^\d{4}-\d{2}-\d{2}$/.test(v.date || "") ? v.date : champs.date,
          categorie: toutesCategories.includes(v.categorie) ? v.categorie : "Autre",
        };
        CLES_MONTANTS.forEach((k) => { champs[k] = v[k] ? String(num(v[k])) : ""; });
        // Un taux avec base mais sans TVA lue : TVA calculée ; TTC lu différent du calcul : à vérifier.
        TAUX.forEach((x) => { if (champs["ht" + x.k] && !champs["tva" + x.k]) champs["tva" + x.k] = String(r2((num(champs["ht" + x.k]) * x.t) / 100)); });
        const tot = totauxChamps(champs);
        const doute = [];
        if (v.ttc && Math.abs(tot.ttc - num(v.ttc)) > 0.05) doute.push("ht20", "ht10", "ht55", "ht0");
        incertains = [...(j.incertains || []), ...doute];
      } catch (e) {
        setErreur(`Lecture automatique impossible (${e.message}). Tu peux saisir les montants à la main, la photo est conservée.`);
      }
      setBrouillon({ champs, photo: pourStock, photoType: typeFichier, incertains, manuel: {} });
      if (estPdf && !pourStock) setErreur((e0) => e0 || "PDF lu, mais trop lourd pour être conservé avec le frais : garde-le de ton côté.");
    } catch (e) {
      setErreur(e.message || "Photo illisible.");
    } finally {
      setLecture(false);
      if (fichier.current) fichier.current.value = "";
    }
  };

  const majChamp = (k, v) => setBrouillon((b) => {
    const champs = { ...b.champs, [k]: v };
    const manuel = { ...(b.manuel || {}) };
    const m = /^(ht|tva)(20|10|55)$/.exec(k);
    if (m && m[1] === "tva") manuel[m[2]] = true;
    if (m && m[1] === "ht" && !manuel[m[2]]) {
      const t = TAUX.find((x) => x.k === m[2]).t;
      champs["tva" + m[2]] = v === "" ? "" : String(r2((num(v) * t) / 100));
    }
    return { ...b, champs, manuel, incertains: b.incertains.filter((x) => x !== k) };
  });

  const valider = async () => {
    const c = brouillon.champs;
    if (!c.date) { setErreur("Indique la date."); return; }
    const tot = totauxChamps(c);
    if (!(tot.ttc > 0)) { setErreur("Indique au moins une base HT avec son taux de TVA."); return; }
    const id = brouillon.id || uid();
    const ventil = [
      ...TAUX.map((x) => ({ taux: x.t, ht: r2(num(c["ht" + x.k])), tva: r2(num(c["tva" + x.k])) })).filter((l) => l.ht || l.tva),
      ...(num(c.ht0) ? [{ taux: 0, ht: r2(num(c.ht0)), tva: 0 }] : []),
    ];
    const benefs = CATEGORIES_BENEFICIAIRES.includes(c.categorie) ? (c.benefs || []).filter(benefRempli).map((b) => ({ clientId: b.clientId || "", prenom: (b.prenom || "").trim(), nom: (b.nom || "").trim(), societe: (b.societe || "").trim() })) : [];
    const item = { id, benefs, beneficiaires: [...new Set(benefs.map((b) => b.clientId).filter(Boolean))], beneficiairesNoms: benefs.map(libelleBenef), devisId: c.devisId || "", date: c.date, fournisseur: c.fournisseur.trim(), categorie: (c.categorie || "").trim() || "Autre", ht: tot.ht, tva: tot.tva, ttc: tot.ttc, ventil, tvaRecuperable: c.tvaRecuperable !== false, photo: Boolean(brouillon.photo) || Boolean(brouillon.aPhoto), photoType: brouillon.photo ? brouillon.photoType || "image" : brouillon.aPhotoType || "image" };
    try {
      if (brouillon.photo) await savePhoto(id, brouillon.photo);
    } catch (e) { setErreur("Photo non enregistrée : " + (e.message || e)); }
    saveFrais(brouillon.id ? fraisList.map((x) => (x.id === id ? item : x)) : [item, ...fraisList]);
    if (item.date.slice(0, 7) !== mois) setMois(item.date.slice(0, 7));
    setBrouillon(null); setNouvCat(false); setErreur("");
  };

  const modifier = (x) => { setNouvCat(false); setBrouillon({ id: x.id, aPhoto: x.photo, aPhotoType: x.photoType, photo: null, incertains: [], manuel: { 20: true, 10: true, 55: true }, champs: champsDepuisVentil(x) }); };
  const supprimer = async (x) => {
    if (!window.confirm(`Supprimer ce frais (${x.fournisseur || x.categorie}, ${eur(x.ttc)}) ?`)) return;
    saveFrais(fraisList.filter((y) => y.id !== x.id));
    try { if (x.photo) await deletePhoto(x.id); } catch (e) { /* sans importance */ }
  };
  const voirPhoto = async (x) => {
    try {
      const p = await loadPhoto(x.id);
      if (!p) { setErreur("Fichier introuvable."); return; }
      const titre = `${x.fournisseur || x.categorie} · ${fdate(x.date)}`;
      if (x.photoType === "pdf") {
        const bin = atob(p); const oct = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) oct[i] = bin.charCodeAt(i);
        setVue({ pdf: URL.createObjectURL(new Blob([oct], { type: "application/pdf" })), titre });
      } else setVue({ src: `data:image/jpeg;base64,${p}`, titre });
    } catch (e) { setErreur("Fichier illisible : " + (e.message || e)); }
  };

  const exporter = async () => {
    const l = [["Date", "Fournisseur", "Catégorie", "HT", "TVA", "TTC", "HT 20 %", "TVA 20 %", "HT 10 %", "TVA 10 %", "HT 5,5 %", "TVA 5,5 %", "HT sans TVA", "TVA récupérable", "Photo", "Affaire", "Clients concernés"]];
    duMois.forEach((x) => {
      const v = (t) => ventilationFrais(x).filter((y) => y.taux === t);
      const h = (t) => v(t).reduce((s, y) => s + y.ht, 0), tv = (t) => v(t).reduce((s, y) => s + y.tva, 0);
      l.push([x.date, x.fournisseur, x.categorie, x.ht, x.tva, x.ttc, h(20), tv(20), h(10), tv(10), h(5.5), tv(5.5), h(0), x.tvaRecuperable === false ? "non" : "oui", x.photo ? `photos/${x.date}_${x.id.slice(-5)}.${x.photoType === "pdf" ? "pdf" : "jpg"}` : "", libAffaire(x.devisId), (x.beneficiairesNoms || []).filter(Boolean).join(" ; ")]);
    });
    const avecPhotos = duMois.some((x) => x.photo);
    if (!avecPhotos) { telecharger(new Blob([csv(l)], { type: "text/csv;charset=utf-8" }), `Frais_reels_${mois}.csv`); return; }
    try {
      const JSZipMod = await import("jszip");
      const JSZip = JSZipMod.default || JSZipMod;
      const zip = new JSZip();
      zip.file(`Frais_reels_${mois}.csv`, csv(l));
      for (const x of duMois) {
        if (!x.photo) continue;
        const p = await loadPhoto(x.id);
        if (p) zip.file(`photos/${x.date}_${x.id.slice(-5)}.${x.photoType === "pdf" ? "pdf" : "jpg"}`, p, { base64: true });
      }
      telecharger(await zip.generateAsync({ type: "blob" }), `Frais_reels_${mois}.zip`);
    } catch (e) { setErreur("Export impossible : " + (e.message || e)); }
  };

  const champ = ({ k, label, type = "text", inputMode }) => (
    <label key={k} className="flex flex-col gap-1 text-sm min-w-0">
      <span className={`font-medium ${brouillon.incertains.includes(k) ? "text-amber-600" : "text-slate-500"}`}>{label}{brouillon.incertains.includes(k) ? " (à vérifier)" : ""}</span>
      <input type={type} inputMode={inputMode} value={brouillon.champs[k]} onChange={(e) => majChamp(k, e.target.value)}
        className={`${inputCls} ${brouillon.incertains.includes(k) ? "border-amber-400 bg-amber-50" : ""}`} />
    </label>
  );

  const inputMontant = (k) => (
    <input type="text" inputMode="decimal" value={brouillon.champs[k]} onChange={(e) => majChamp(k, e.target.value)}
      className={`${inputCls} ${brouillon.incertains.includes(k) ? "border-amber-400 bg-amber-50" : ""}`} aria-label={k} />
  );

  return (
    <div>
      <div className="flex items-center justify-end flex-wrap gap-3 mb-4">
        <SelecteurMois mois={mois} setMois={setMois} />
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 mb-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-50 rounded-lg p-3"><div className="text-xs text-slate-500">Total TTC du mois</div><div className="text-xl font-semibold text-slate-800 tabular-nums">{eur(totalTtc)}</div></div>
          <div className="bg-slate-50 rounded-lg p-3"><div className="text-xs text-slate-500">dont TVA récupérable</div><div className="text-xl font-semibold text-slate-800 tabular-nums">{eur(totalTva)}</div></div>
        </div>
        <div className="mt-3 flex gap-2 flex-wrap">
          <input ref={fichier} type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => lirePhoto(e.target.files?.[0])} />
          <button className={`${btnCls} bg-slate-900 hover:bg-slate-800 text-white font-semibold flex-1 sm:flex-none`} disabled={lecture} onClick={() => fichier.current?.click()}>
            <Camera size={16} /> {lecture ? "Lecture en cours…" : "Photo, image ou PDF"}
          </button>
          <button className={btnOutline} onClick={() => setBrouillon({ champs: { ...VIDE, date: new Date().toISOString().slice(0, 10) }, photo: null, incertains: [], manuel: {} })}><Plus size={15} /> Saisie manuelle</button>
          <button className={btnOutline} onClick={exporter} disabled={duMois.length === 0}><Download size={15} /> Export du mois</button>
        </div>
      </div>

      {erreur && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl p-3 mb-4 flex justify-between gap-2">
          <span>{erreur}</span><button onClick={() => setErreur("")} aria-label="Fermer"><X size={15} /></button>
        </div>
      )}

      {brouillon && (
        <div className="bg-white border-2 border-amber-300 rounded-xl p-4 mb-4">
          <div className="font-semibold text-slate-800 mb-1">{brouillon.id ? "Modifier le frais" : brouillon.photo ? "Lecture de la photo" : "Nouveau frais"}</div>
          {brouillon.photo && <div className="text-xs text-slate-500 mb-3">Vérifie les champs, corrige si besoin, puis valide.</div>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {champ({ k: "fournisseur", label: "Fournisseur" })}
            {champ({ k: "date", label: "Date", type: "date" })}
            <label className="flex flex-col gap-1 text-sm min-w-0 sm:col-span-2">
              <span className="font-medium text-slate-500">Affaire (devis) : pour calculer la marge réelle</span>
              <select className={inputCls} value={brouillon.champs.devisId || ""} onChange={(e) => majChamp("devisId", e.target.value)}>
                <option value="">Aucune (frais généraux)</option>
                {affaires.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm min-w-0">
              <span className="font-medium text-slate-500">Catégorie</span>
              <select className={inputCls} value={nouvCat ? "__new__" : brouillon.champs.categorie}
                onChange={(e) => { if (e.target.value === "__new__") { setNouvCat(true); majChamp("categorie", ""); } else { setNouvCat(false); majChamp("categorie", e.target.value); } }}>
                {toutesCategories.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="__new__">+ Nouvelle catégorie…</option>
              </select>
              {nouvCat && <input className={inputCls} autoFocus placeholder="Nom de la catégorie" value={brouillon.champs.categorie} onChange={(e) => majChamp("categorie", e.target.value)} />}
            </label>
          </div>
          <div className="mt-4">
            <div className="text-sm font-medium text-slate-500 mb-1">Ventilation par taux de TVA</div>
            <div className="grid grid-cols-[3.5rem_1fr_1fr] gap-x-2 gap-y-2 items-center">
              <span /><span className="text-xs text-slate-400">Base HT (€)</span><span className="text-xs text-slate-400">TVA (€)</span>
              {TAUX.map((x) => (
                <React.Fragment key={x.k}>
                  <span className="text-sm text-slate-700">{x.label}</span>
                  {inputMontant("ht" + x.k)}
                  {inputMontant("tva" + x.k)}
                </React.Fragment>
              ))}
              <span className="text-sm text-slate-700">0 %</span>
              {inputMontant("ht0")}
              <span className="text-xs text-slate-400">sans TVA</span>
            </div>
            <div className="mt-3 flex justify-between items-center bg-slate-50 rounded-lg px-3 py-2 text-sm">
              <span className="text-slate-500">HT {eur(totauxChamps(brouillon.champs).ht)} · TVA {eur(totauxChamps(brouillon.champs).tva)}</span>
              <span className="font-semibold text-slate-800">TTC {eur(totauxChamps(brouillon.champs).ttc)}</span>
            </div>
          </div>
          {CATEGORIES_BENEFICIAIRES.includes(brouillon.champs.categorie) && (
            <div className="mt-4">
              <div className="text-sm font-medium text-slate-500 mb-1">Bénéficiaire{(brouillon.champs.benefs || []).length > 1 ? "s" : ""}</div>
              <div className="flex flex-col gap-3">
                {(brouillon.champs.benefs || [{ ...BENEF_VIDE }]).map((b, i, arr) => {
                  const maj = (patch) => majChamp("benefs", arr.map((v, j) => (j === i ? { ...v, ...patch } : v)));
                  const cli = clients.find((k) => k.id === b.clientId);
                  const contacts = contactsDuClient(cli);
                  return (
                    <div key={i} className="border border-slate-200 rounded-lg p-3 bg-slate-50">
                      <div className="flex items-center gap-2">
                        <select className={inputCls} value={b.clientId} onChange={(e) => {
                          const k = clients.find((x) => x.id === e.target.value);
                          if (!k) { maj({ clientId: "" }); return; }
                          const cs = contactsDuClient(k);
                          maj({ clientId: k.id, societe: k.societe || "", ...(cs.length === 1 ? decoupeNom(cs[0]) : { prenom: "", nom: "" }) });
                        }}>
                          <option value="">Saisie manuelle (hors liste clients)</option>
                          {[...clients].sort((x, y) => String(x.societe).localeCompare(String(y.societe), "fr")).map((c) => <option key={c.id} value={c.id}>{c.societe}</option>)}
                        </select>
                        {arr.length > 1 && (
                          <button type="button" className="p-2 text-red-500 hover:text-red-700 shrink-0" aria-label="Retirer ce bénéficiaire" onClick={() => majChamp("benefs", arr.filter((_, j) => j !== i))}><X size={17} /></button>
                        )}
                      </div>
                      {contacts.length > 1 && (
                        <select className={`${inputCls} mt-2`} value="" onChange={(e) => e.target.value && maj(decoupeNom(e.target.value))}>
                          <option value="">Choisir un contact de ce client…</option>
                          {contacts.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2">
                        <input className={inputCls} placeholder="Prénom" value={b.prenom} onChange={(e) => maj({ prenom: e.target.value })} />
                        <input className={inputCls} placeholder="Nom" value={b.nom} onChange={(e) => maj({ nom: e.target.value })} />
                        <input className={inputCls} placeholder="Société" value={b.societe} onChange={(e) => maj({ societe: e.target.value })} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <button type="button" className={`${btnOutline} mt-2`} onClick={() => majChamp("benefs", [...(brouillon.champs.benefs || []), { ...BENEF_VIDE }])}><Plus size={15} /> Ajouter un bénéficiaire</button>
              {brouillon.champs.categorie === "Cadeaux clients" && (brouillon.champs.benefs || []).filter(benefRempli).length > 1 && totauxChamps(brouillon.champs).ttc > 0 && (
                <div className="text-xs text-slate-500 mt-2">Soit environ {eur(totauxChamps(brouillon.champs).ttc / (brouillon.champs.benefs || []).filter(benefRempli).length)} TTC par bénéficiaire (pour le plafond des cadeaux, à vérifier avec ton comptable).</div>
              )}
            </div>
          )}
          {CATEGORIES_TVA_A_VERIFIER.includes(brouillon.champs.categorie) && (
            <div className="mt-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              TVA à vérifier avec ton comptable pour « {brouillon.champs.categorie} » (plafonds, justification, récupérable ou non).
            </div>
          )}
          <label className="flex items-center gap-2 text-sm text-slate-600 mt-3">
            <input type="checkbox" checked={brouillon.champs.tvaRecuperable !== false} onChange={(e) => majChamp("tvaRecuperable", e.target.checked)} />
            TVA récupérable (à décocher si ton comptable l'exclut, par exemple certains carburants)
          </label>
          <div className="flex gap-2 mt-4">
            <button className={btnPrimary} onClick={valider}><Check size={15} /> Valider</button>
            <button className={btnOutline} onClick={() => { setBrouillon(null); setNouvCat(false); setErreur(""); }}>Annuler</button>
            {!brouillon.id && <button className={btnOutline} onClick={() => fichier.current?.click()}><Camera size={15} /> Autre photo</button>}
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
        {duMois.length === 0 && <div className="p-6 text-center text-sm text-slate-400">Aucun frais ce mois-ci.</div>}
        {duMois.map((x) => (
          <div key={x.id} className="p-3 flex items-center gap-3">
            <button className="min-w-0 flex-1 text-left" onClick={() => modifier(x)}>
              <div className="text-sm text-slate-800 truncate">{x.categorie}{x.fournisseur ? ` · ${x.fournisseur}` : ""}</div>
              <div className="text-xs text-slate-400">{fdate(x.date)}{(x.beneficiairesNoms || []).filter(Boolean).length ? ` · ${x.beneficiairesNoms.filter(Boolean).join(", ")}` : ""}{x.devisId && libAffaire(x.devisId) ? ` · ${libAffaire(x.devisId).split(" · ")[0]}` : ""} · HT {eur(x.ht)}{(() => { const t = ventilationFrais(x).filter((l) => l.tva > 0).map((l) => String(l.taux).replace(".", ",") + " %"); return t.length > 1 ? ` · TVA ${t.join(" + ")}` : ""; })()}{x.tvaRecuperable === false ? " · TVA non récupérable" : ""}</div>
            </button>
            <div className="text-right whitespace-nowrap tabular-nums">
              <div className="text-sm font-medium text-slate-800">{eur(x.ttc)}</div>
              <div className="text-xs text-slate-400">TVA {eur(x.tva)}</div>
            </div>
            {x.photo && <button className="p-2 text-slate-500 hover:text-slate-800" onClick={() => voirPhoto(x)} aria-label="Voir la photo"><ImageIcon size={18} /></button>}
            <button className="p-2 text-red-500 hover:text-red-700" onClick={() => supprimer(x)} aria-label="Supprimer"><Trash2 size={17} /></button>
          </div>
        ))}
      </div>

      {vue && (
        <div className="fixed inset-0 z-50 bg-black/70 flex flex-col items-center justify-center p-4" onClick={() => setVue(null)}>
          <div className="text-white text-sm mb-2">{vue.titre}</div>
          {vue.pdf ? (
            <a href={vue.pdf} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="px-4 py-3 rounded-lg bg-amber-500 text-slate-900 font-semibold text-sm">Ouvrir le PDF</a>
          ) : (
            <img src={vue.src} alt="Facture" className="max-h-[80vh] max-w-full rounded-lg bg-white" />
          )}
          <button className="mt-3 px-4 py-2 rounded-lg bg-white text-slate-800 text-sm" onClick={() => setVue(null)}>Fermer</button>
        </div>
      )}
    </div>
  );
}
