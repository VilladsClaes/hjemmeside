<%@ WebHandler Language="C#" Class="Blog" %>

// Henter de seneste indlæg fra blog.villadsclaes.dk/rss.xml og sender en kort JSON-version videre til forsiden.
// Bloggens feed sender ingen CORS-header, så browseren kan ikke hente det direkte. Derfor går det gennem serveren.
// Svaret gemmes i 10 minutter, så bloggen ikke bliver kaldt for hver eneste besøgende.
// Webhotellet kører .NET Framework og oversætter filen selv, så koden holder sig til C# 5.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Web;
using System.Web.Caching;
using System.Web.Script.Serialization;
using System.Xml;

public class Blog : IHttpHandler
{
  const string Feed = "https://blog.villadsclaes.dk/rss.xml";
  const string Forside = "https://blog.villadsclaes.dk/";
  const int Antal = 3;
  const int CacheSekunder = 600;

  public bool IsReusable { get { return true; } }

  public void ProcessRequest(HttpContext context)
  {
    var res = context.Response;
    res.ContentType = "application/json";
    res.ContentEncoding = Encoding.UTF8;
    res.Cache.SetCacheability(HttpCacheability.NoCache);
    res.AddHeader("X-Content-Type-Options", "nosniff");

    var cache = HttpRuntime.Cache;
    var frisk = cache["blog-frisk"] as string;
    if (frisk != null) { res.Write(frisk); return; }

    string json;
    try
    {
      json = Omsaet(HentRaat());
    }
    catch (Exception)
    {
      // Hvis bloggen driller, viser vi hellere lidt gamle data end ingenting
      var gammel = cache["blog-gammel"] as string;
      if (gammel != null) { res.Write(gammel); return; }
      res.StatusCode = 502;
      res.TrySkipIisCustomErrors = true;
      res.Write("{\"fejl\":\"Kunne ikke hente bloggen\"}");
      return;
    }

    cache.Insert("blog-frisk", json, null, DateTime.UtcNow.AddSeconds(CacheSekunder), Cache.NoSlidingExpiration);
    cache.Insert("blog-gammel", json, null, DateTime.UtcNow.AddDays(7), Cache.NoSlidingExpiration);
    res.Write(json);
  }

  static string HentRaat()
  {
    ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
    var req = (HttpWebRequest)WebRequest.Create(Feed);
    req.Timeout = 6000;
    req.UserAgent = "mig.villadsclaes.dk";
    using (var svar = (HttpWebResponse)req.GetResponse())
    using (var laeser = new StreamReader(svar.GetResponseStream(), Encoding.UTF8))
    {
      return laeser.ReadToEnd();
    }
  }

  // Gør RSS om til { blog, indlaeg: [{ titel, url, dato, beskrivelse, emner }] }
  public static string Omsaet(string raa)
  {
    var doc = new XmlDocument { XmlResolver = null };
    doc.LoadXml(raa);
    var items = doc.SelectNodes("/rss/channel/item");
    if (items == null) throw new InvalidDataException("Uventet feed");

    var ud = new List<object>();
    foreach (XmlNode item in items)
    {
      if (ud.Count == Antal) break;
      var url = Tekst(item, "link");
      // Link kun til selve bloggen
      if (!url.StartsWith(Forside, StringComparison.Ordinal)) continue;

      var dato = "";
      DateTime d;
      if (DateTime.TryParse(Tekst(item, "pubDate"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d))
        dato = d.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

      var emner = new List<string>();
      foreach (XmlNode k in item.SelectNodes("category")) emner.Add(k.InnerText.Trim());

      ud.Add(new Dictionary<string, object> {
        { "titel", Tekst(item, "title") },
        { "url", url },
        { "dato", dato },
        { "beskrivelse", Tekst(item, "description") },
        { "emner", emner },
      });
    }
    if (ud.Count == 0) throw new InvalidDataException("Ingen indlæg");

    return new JavaScriptSerializer().Serialize(new Dictionary<string, object> { { "blog", Forside }, { "indlaeg", ud } });
  }

  static string Tekst(XmlNode n, string navn)
  {
    var e = n.SelectSingleNode(navn);
    return e == null ? "" : e.InnerText.Trim();
  }
}
