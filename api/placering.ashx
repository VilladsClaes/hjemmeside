<%@ WebHandler Language="C#" Class="Placering" %>
<%@ Assembly Name="System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35" %>

// Min placering lige nu: telefonen (OwnTracks i HTTP-mode) sender sin GPS-position
// hertil med POST, og forsidens lille kort henter den tilbage med GET som JSON.
// Ingen Firebase, ingen konto og ingen API-nøgle — kun webhotellets egen ASP.NET.
//
// Adgang: POST kræver ?token=..., som skal matche App_Data/placering-token.txt.
// Filen skrives af GitHub Actions ud fra secret'en PLACERING_TOKEN og udleveres
// aldrig af IIS. Uden token kan ingen flytte prikken på kortet.
//
// Privatliv: GET returnerer positionen AFRUNDET til 4 decimaler (ca. 10 meter),
// og kun hvis den er frisk nok (MAX_ALDER_MINUTTER). Er den ældre, kommer den
// med status "stale", så kortet kan vise hvor jeg sidst var.
//
// Webhotellet kører .NET Framework og oversætter filen selv, så koden holder
// sig til C# 5 (ingen interpolation, ?. eller nameof).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Web;
using System.Web.Script.Serialization;

public class Placering : IHttpHandler
{
  const int MaxAlderMinutter = 30;
  const string CacheNoegle = "placering-seneste";
  const string FilNavn = "villads-placering.json";

  public bool IsReusable { get { return false; } }

  public void ProcessRequest(HttpContext context)
  {
    var res = context.Response;
    res.ContentType = "application/json";
    res.ContentEncoding = Encoding.UTF8;
    res.Cache.SetCacheability(HttpCacheability.NoCache);
    res.AddHeader("X-Content-Type-Options", "nosniff");

    if (context.Request.HttpMethod == "POST") ModtagRapport(context);
    else VisSeneste(context);
  }

  // ---------- POST: en ny position fra telefonen ----------

  static void ModtagRapport(HttpContext context)
  {
    var res = context.Response;
    var forventet = LaesToken(context);
    if (forventet == "")
    {
      Fejl(res, 503, "Placeringen er ikke sat op endnu: PLACERING_TOKEN mangler.");
      return;
    }

    var givet = context.Request.QueryString["token"];
    if (!TokenPasser(givet == null ? "" : givet, forventet))
    {
      Fejl(res, 401, "Ugyldig eller manglende token.");
      return;
    }

    // ?ryd=1 stopper delingen med det samme, så kortet ikke viser en gammel prik.
    if (context.Request.QueryString["ryd"] == "1")
    {
      Ryd();
      SvarOk(res);
      return;
    }

    string krop;
    try
    {
      using (var laeser = new StreamReader(context.Request.InputStream, Encoding.UTF8))
      {
        krop = laeser.ReadToEnd();
      }
    }
    catch (Exception)
    {
      Fejl(res, 400, "Kunne ikke læse forespørgslen.");
      return;
    }

    if (krop.Length > 4000)
    {
      Fejl(res, 413, "Forespørgslen er for stor.");
      return;
    }

    IDictionary<string, object> data = null;
    try
    {
      data = new JavaScriptSerializer().DeserializeObject(krop) as IDictionary<string, object>;
    }
    catch (Exception)
    {
      // Falder igennem til fejlen nedenfor
    }
    if (data == null)
    {
      Fejl(res, 400, "Kunne ikke læse JSON.");
      return;
    }

    // OwnTracks sender også andre beskedtyper (lwt, waypoints, status ...).
    // Dem svarer vi pænt på, men gemmer ikke.
    double lat, lon;
    if (Tekst(data, "_type") != "location" || !ProevTal(data, "lat", out lat) || !ProevTal(data, "lon", out lon)
      || lat < -90 || lat > 90 || lon < -180 || lon > 180)
    {
      SvarOk(res);
      return;
    }

    double praecision, tst;
    var gemt = new Dictionary<string, object>();
    gemt["lat"] = lat;
    gemt["lng"] = lon;
    gemt["acc"] = ProevTal(data, "acc", out praecision) ? Math.Round(praecision) : 0;
    gemt["tst"] = ProevTal(data, "tst", out tst) && tst > 0 ? (long)tst : Nu();

    Gem(gemt);
    SvarOk(res);
  }

  // OwnTracks' HTTP-mode forventer et JSON-array som svar; en tom liste betyder
  // "intet at rapportere".
  static void SvarOk(HttpResponse res)
  {
    res.Write("[]");
  }

  // ---------- GET: den seneste position, afrundet ----------

  static void VisSeneste(HttpContext context)
  {
    var res = context.Response;
    var data = Laes();
    if (data == null)
    {
      res.Write("{\"status\":\"unavailable\"}");
      return;
    }

    double lat, lon, praecision, tst;
    if (!ProevTal(data, "lat", out lat) || !ProevTal(data, "lng", out lon)
      || lat < -90 || lat > 90 || lon < -180 || lon > 180)
    {
      res.Write("{\"status\":\"unavailable\"}");
      return;
    }

    var tid = ProevTal(data, "tst", out tst) && tst > 0 ? (long)tst : Nu();
    var alderMinutter = Math.Max(0, (Nu() - tid) / 60.0);

    var ud = new Dictionary<string, object>();
    ud["status"] = alderMinutter > MaxAlderMinutter ? "stale" : "ok";
    ud["lat"] = Math.Round(lat, 4);
    ud["lng"] = Math.Round(lon, 4);
    ud["accuracyMeters"] = ProevTal(data, "acc", out praecision) ? (int)Math.Round(praecision) : 0;
    ud["updatedMinutesAgo"] = (int)Math.Round(alderMinutter);

    res.Write(new JavaScriptSerializer().Serialize(ud));
  }

  // ---------- Lager ----------

  static IDictionary<string, object> Laes()
  {
    var cachet = HttpRuntime.Cache[CacheNoegle] as IDictionary<string, object>;
    if (cachet != null) return cachet;

    try
    {
      var fil = LagerFil();
      if (!File.Exists(fil)) return null;
      var json = File.ReadAllText(fil, Encoding.UTF8);
      var data = new JavaScriptSerializer().DeserializeObject(json) as IDictionary<string, object>;
      if (data == null) return null;
      HttpRuntime.Cache.Insert(CacheNoegle, data);
      return data;
    }
    catch (Exception)
    {
      return null;
    }
  }

  static void Gem(IDictionary<string, object> data)
  {
    HttpRuntime.Cache.Insert(CacheNoegle, data);
    try
    {
      using (var strom = new FileStream(LagerFil(), FileMode.Create, FileAccess.Write, FileShare.None))
      using (var skriver = new StreamWriter(strom, new UTF8Encoding(false)))
      {
        skriver.Write(new JavaScriptSerializer().Serialize(data));
      }
    }
    catch (Exception)
    {
      // Kan webhotellet ikke skrive, lever positionen videre i cachen, indtil
      // app-poolen genstartes. Kortet virker altså stadig, mens jeg er aktiv.
    }
  }

  static void Ryd()
  {
    HttpRuntime.Cache.Remove(CacheNoegle);
    try
    {
      var fil = LagerFil();
      if (File.Exists(fil)) File.Delete(fil);
    }
    catch (Exception) { }
  }

  // Temp-mappen er altid skrivbar for webhotellets app-pool, i modsætning til
  // selve webroden, og overlever at app-poolen genstartes.
  static string LagerFil()
  {
    return Path.Combine(Path.GetTempPath(), FilNavn);
  }

  // ---------- Hjælpere ----------

  static string LaesToken(HttpContext context)
  {
    try
    {
      var fil = context.Server.MapPath("~/App_Data/placering-token.txt");
      return File.Exists(fil) ? File.ReadAllText(fil).Trim() : "";
    }
    catch (Exception)
    {
      return "";
    }
  }

  // Sammenligner uden at afsløre længden af den forventede token.
  static bool TokenPasser(string givet, string forventet)
  {
    if (forventet == "" || givet.Length != forventet.Length) return false;
    var forskel = 0;
    for (var i = 0; i < forventet.Length; i++) forskel |= givet[i] ^ forventet[i];
    return forskel == 0;
  }

  static string Tekst(IDictionary<string, object> d, string navn)
  {
    object v;
    if (d == null || !d.TryGetValue(navn, out v) || v == null) return "";
    return Convert.ToString(v, CultureInfo.InvariantCulture);
  }

  static bool ProevTal(IDictionary<string, object> d, string navn, out double vaerdi)
  {
    vaerdi = 0;
    object v;
    if (d == null || !d.TryGetValue(navn, out v) || v == null) return false;
    try
    {
      vaerdi = Convert.ToDouble(v, CultureInfo.InvariantCulture);
    }
    catch (Exception)
    {
      return false;
    }
    if (double.IsNaN(vaerdi) || double.IsInfinity(vaerdi)) return false;
    return true;
  }

  static long Nu()
  {
    return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
  }

  static void Fejl(HttpResponse res, int status, string besked)
  {
    res.StatusCode = status;
    res.TrySkipIisCustomErrors = true;
    res.Write(new JavaScriptSerializer().Serialize(new Dictionary<string, string> { { "fejl", besked } }));
  }
}
