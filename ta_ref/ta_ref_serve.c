/* What a frozen-release serve adds to the generated transport: seeded inputs
 * and hashed outputs on abstract_call, the member's waiver hook and adapters,
 * the ref_* methods that hand the member's data to the driver, and a refusal
 * of every function the release lacks. #included by ta_abstract_serve.c under
 * -DTA_REF_SERVE, after the transport's globals.
 *
 * Nothing here may read TA_Globals: the frozen library's layout of it is not
 * the one in the current headers. */

#include "fuzz_data.h"
#include "ta_ref.h"
#include "ta_ref_absent.h"   /* builder-generated: the functions the release lacks */
#include "ta_ref_unst.h"     /* builder-generated: each function's unstable-period ids */

#define TA_REF_MAXN   4096
#define TA_REF_MAXOPT 64

static double g_refGen[6][TA_REF_MAXN];   /* open, high, low, close, volume, OI */
static int    g_refGenN;

double ta_ref_opt( const TaRefCase *c, const char *name, double dflt )
{
   int i;
   for( i = 0; i < c->nbOpt; i++ )
      if( strcmp( c->optName[i], name ) == 0 )
         return c->optValue[i];
   return dflt;
}

int ta_ref_index_tie( const TaRefCase *c )
{
   int period = (int)ta_ref_opt( c, "optInTimePeriod", 0 );
   int wantMax = strcmp( c->func, "MININDEX" ) != 0;
   int wantMin = strcmp( c->func, "MAXINDEX" ) != 0;
   int first, t, i;

   if( period < 2 || c->endIdx >= c->n ) return 0;
   first = (c->startIdx > period - 1) ? c->startIdx : period - 1;
   for( t = first; t <= c->endIdx; t++ )
   {
      double hi = c->close[t], lo = hi;
      int nbHi = 1, nbLo = 1;

      for( i = t - period + 1; i < t; i++ )
      {
         double x = c->close[i];
         if( x > hi ) { hi = x; nbHi = 1; } else if( x == hi ) nbHi++;
         if( x < lo ) { lo = x; nbLo = 1; } else if( x == lo ) nbLo++;
      }
      if( (wantMax && nbHi > 1) || (wantMin && nbLo > 1) ) return 1;
   }
   return 0;
}

/* Fast-K's flat test, bit-exact with the current library's. */
#define FLAT_EPSILON 1e-14 /* TA_EPSILON */
static int flat_range( const double *h, const double *l, int period, int t )
{
   double hi = h[t], lo = l[t];
   int i;

   for( i = t - period + 1; i < t; i++ )
   {
      if( h[i] > hi ) hi = h[i];
      if( l[i] < lo ) lo = l[i];
   }
   return fabs( hi - lo ) <= FLAT_EPSILON * (fabs( hi ) + fabs( lo ));
}

/* Smooths a Fast-K series the way the frozen function does. k has nb values,
 * the last of them on the case's last output; d is NULL for one stage. */
static int stoch_smooth( const double *k, int nb, const int *period, const int *maType,
                         double *s, double *d )
{
   int beg, n = 0;

   if( TA_MA( 0, nb - 1, k, period[0], (TA_MAType)maType[0], &beg, &n, s ) != TA_SUCCESS ) return -1;
   if( !d ) return n;
   if( TA_MA( 0, n - 1, s, period[1], (TA_MAType)maType[1], &beg, &n, d ) != TA_SUCCESS ) return -1;
   memmove( s, s + beg, (size_t)n * sizeof(double) );
   return n;
}

/* The smoothed lines carry a changed Fast-K to later bars, so they are rebuilt
 * by the frozen library itself. The same steps on the unchanged Fast-K must
 * first give the frozen outputs bit for bit: a step that drifted from the
 * release adapts nothing and fails the comparison. */
int ta_ref_flat_range( const TaRefCase *c, int outBegIdx, int outNBElement,
                       double *const *outReal )
{
   static double rsi[TA_REF_MAXN], k0[TA_REF_MAXN], k1[TA_REF_MAXN], pass[TA_REF_MAXN];
   static double w[3][TA_REF_MAXN];
   const double *h = c->high, *l = c->low, *x = c->close;
   int isStochF = strcmp( c->func, "STOCHF" ) == 0, isRsi = strcmp( c->func, "STOCHRSI" ) == 0;
   int isKdj = strcmp( c->func, "KDJ" ) == 0, isStoch = isKdj || strcmp( c->func, "STOCH" ) == 0;
   int period, stage[2], maType[2], lbK, nbK, first, beg, nb, i, j, pass2, nbOut, changed = 0;

   if( outNBElement < 1 || outBegIdx + outNBElement > c->n ) return 0;
   if( strcmp( c->func, "WILLR" ) == 0 )
   {
      period = (int)ta_ref_opt( c, "optInTimePeriod", 0 );
      if( period < 1 || outBegIdx < period - 1 ) return 0;
      for( i = 0; i < outNBElement; i++ )
         if( outReal[0][i] == 0.0 && flat_range( h, l, period, outBegIdx + i ) )
         {
            outReal[0][i] = -50.0;
            changed++;
         }
      return changed;
   }
   if( !isStochF && !isRsi && !isStoch ) return 0;

   period    = (int)ta_ref_opt( c, "optInFastK_Period", 0 );
   stage[0]  = (int)ta_ref_opt( c, isStoch ? "optInSlowK_Period" : "optInFastD_Period", 0 );
   maType[0] = (int)ta_ref_opt( c, isStoch ? "optInSlowK_MAType" : "optInFastD_MAType", 0 );
   stage[1]  = (int)ta_ref_opt( c, "optInSlowD_Period", 0 );
   maType[1] = (int)ta_ref_opt( c, "optInSlowD_MAType", 0 );
   lbK = TA_MA_Lookback( stage[0], (TA_MAType)maType[0] );
   if( isStoch ) lbK += TA_MA_Lookback( stage[1], (TA_MAType)maType[1] );
   nbK   = lbK + outNBElement;
   first = outBegIdx - lbK;     /* bar of the first Fast-K the call uses */
   if( period < 1 || lbK < 0 || first < period - 1 || nbK > TA_REF_MAXN ) return 0;
   if( isRsi )
   {
      if( TA_RSI( first - period + 1, outBegIdx + outNBElement - 1, c->close,
                  (int)ta_ref_opt( c, "optInTimePeriod", 0 ), &beg, &nb, rsi ) != TA_SUCCESS
          || beg != first - period + 1 || nb != nbK + period - 1 ) return 0;
      h = l = x = rsi;
      first = period - 1;
   }
   if( TA_STOCHF( first, first + nbK - 1, h, l, x, period, 1, (TA_MAType)0,
                  &beg, &nb, k0, pass ) != TA_SUCCESS || beg != first || nb != nbK ) return 0;
   for( i = j = 0; i < nbK; i++ )
   {
      k1[i] = k0[i] == 0.0 && flat_range( h, l, period, first + i ) ? 50.0 : k0[i];
      j += k1[i] != k0[i];
   }
   if( j == 0 ) return 0;

   nbOut = isKdj ? 3 : 2;
   for( pass2 = 0; pass2 < 2; pass2++ )
   {
      const double *k = pass2 ? k1 : k0;
      if( isStoch )
      {
         if( stoch_smooth( k, nbK, stage, maType, w[0], w[1] ) != outNBElement ) return 0;
         for( i = 0; isKdj && i < outNBElement; i++ )
            w[2][i] = 3.0 * w[0][i] - 2.0 * w[1][i];
      }
      else
      {
         if( stoch_smooth( k, nbK, stage, maType, w[1], NULL ) != outNBElement ) return 0;
         memcpy( w[0], k + lbK, (size_t)outNBElement * sizeof(double) );
      }
      for( j = 0; j < nbOut; j++ )
         if( !pass2 )
         {
            if( memcmp( w[j], outReal[j], (size_t)outNBElement * sizeof(double) ) != 0 ) return 0;
         }
         else
            for( i = 0; i < outNBElement; i++ )
               if( outReal[j][i] != w[j][i] )
               {
                  outReal[j][i] = w[j][i];
                  changed++;
               }
   }
   return changed;
}

static int ta_ref_is_absent( const char *name, int len )
{
   int i;
   for( i = 0; ta_ref_absent[i]; i++ )
      if( (int)strlen( ta_ref_absent[i] ) == len && strncmp( ta_ref_absent[i], name, len ) == 0 )
         return 1;
   return 0;
}

static int ta_ref_json_string( char *resp, int resp_size, int pos, const char *s )
{
   pos = json_appendf( resp, resp_size, pos, "\"" );
   for( ; *s; s++ )
      pos = json_appendf( resp, resp_size, pos, (*s == '"' || *s == '\\') ? "\\%c" : "%c", *s );
   return json_appendf( resp, resp_size, pos, "\"" );
}

static const char *ta_ref_mode_name( TaRefTolMode m )
{
   switch( m )
   {
   case TA_REF_TOL_ABS:             return "abs";
   case TA_REF_TOL_REL_IN:          return "rel_in";
   case TA_REF_TOL_REL_OUT:         return "rel_out";
   case TA_REF_TOL_REL_OUT_INFLOOR: return "rel_out_infloor";
   case TA_REF_TOL_REL_OUT_FLOOR1:  return "rel_out_floor1";
   case TA_REF_TOL_NAN_TO:          return "nan_to";
   }
   return "?";
}

static int ta_ref_count_excluded( void )
{
   int n = 0;
   if( ta_ref_member.excluded )
      while( ta_ref_member.excluded[n] ) n++;
   return n;
}

/* Answers the request and returns 1 when it is a ref_* method or names a
 * function the release lacks; returns 0 to let the transport dispatch it. The
 * refusal comes first because some handlers act before they call the
 * function: an unstable-period id that names the absent function in the
 * current enum can name another, or all of them, in the frozen one. */
static int ta_ref_handle( const char *json, const char *method, int methodLen,
                          char *resp, int resp_size )
{
   const TaRefMember *m = &ta_ref_member;
   int i, pos;

   if( methodLen > 3 && strncmp( method, "TA_", 3 ) == 0 )
   {
      int len = methodLen - 3;
      if( len > 9 && strncmp( method + methodLen - 9, "_Lookback", 9 ) == 0 )
         len -= 9;
      if( ta_ref_is_absent( method + 3, len ) )
      {
         snprintf( resp, resp_size, "{\"error\":\"Unknown method: %.*s\"}", methodLen, method );
         return 1;
      }
      return 0;
   }

   if( (methodLen == 13 && strncmp( method, "abstract_call", 13 ) == 0)
       || (methodLen == 21 && strncmp( method, "abstract_get_lookback", 21 ) == 0) )
   {
      int nameLen = 0;
      const char *name = json_find_string( json, "funcName", &nameLen );
      if( name && ta_ref_is_absent( name, nameLen ) )
      {
         snprintf( resp, resp_size, "{\"error\":\"Unknown function: %.*s\"}", nameLen, name );
         return 1;
      }
      if( json_find_int( json, "metastock" ) && !m->metastock )
      {
         snprintf( resp, resp_size, "{\"error\":\"this release has no MetaStock mode\"}" );
         return 1;
      }
      return 0;
   }

   if( methodLen == 8 && strncmp( method, "ref_info", 8 ) == 0 )
   {
      pos = json_appendf( resp, resp_size, 0,
               "{\"version\":\"%s\",\"commit\":\"%s\",\"libVersion\":\"%s.%s.%s\","
               "\"nbFunctions\":%d,\"intFloor\":%d,\"maTypeMax\":%d,"
               "\"nbExcluded\":%d,\"nbTol\":%d,\"nbWaivers\":%d,\"nbAdapters\":%d,"
               "\"metastock\":%d}",
               TA_REF_VERSION, m->commit ? m->commit : "",
               TA_GetVersionMajor(), TA_GetVersionMinor(), TA_GetVersionPatch(),
               m->nbFunctions, m->intFloor, TA_REF_MATYPE_MAX,
               ta_ref_count_excluded(), m->tol ? m->nbTol : 0,
               m->waivers ? m->nbWaivers : 0, m->adapters ? m->nbAdapters : 0,
               m->metastock );
      (void)pos;
      return 1;
   }

   i = json_find_int( json, "index" );
   if( methodLen == 12 && strncmp( method, "ref_excluded", 12 ) == 0 )
   {
      if( i < 0 || i >= ta_ref_count_excluded() )
         snprintf( resp, resp_size, "{\"error\":\"index out of range\"}" );
      else
      {
         pos = json_appendf( resp, resp_size, 0, "{\"name\":" );
         pos = ta_ref_json_string( resp, resp_size, pos, m->excluded[i] );
         json_appendf( resp, resp_size, pos, "}" );
      }
      return 1;
   }
   if( methodLen == 7 && strncmp( method, "ref_tol", 7 ) == 0 )
   {
      if( !m->tol || i < 0 || i >= m->nbTol )
         snprintf( resp, resp_size, "{\"error\":\"index out of range\"}" );
      else
      {
         pos = json_appendf( resp, resp_size, 0, "{\"func\":" );
         pos = ta_ref_json_string( resp, resp_size, pos, m->tol[i].func );
         json_appendf( resp, resp_size, pos, ",\"mode\":\"%s\",\"tol\":%.17g,\"cap\":%.17g}",
                       ta_ref_mode_name( m->tol[i].mode ), m->tol[i].tol, m->tol[i].cap );
      }
      return 1;
   }
   if( methodLen == 10 && strncmp( method, "ref_waiver", 10 ) == 0 )
   {
      if( !m->waivers || i < 0 || i >= m->nbWaivers )
         snprintf( resp, resp_size, "{\"error\":\"index out of range\"}" );
      else
      {
         pos = json_appendf( resp, resp_size, 0, "{\"id\":" );
         pos = ta_ref_json_string( resp, resp_size, pos, m->waivers[i].id );
         pos = json_appendf( resp, resp_size, pos, ",\"why\":" );
         pos = ta_ref_json_string( resp, resp_size, pos, m->waivers[i].why );
         json_appendf( resp, resp_size, pos, ",\"maxFraction\":%.17g}", m->waivers[i].maxFraction );
      }
      return 1;
   }
   if( methodLen == 11 && strncmp( method, "ref_adapter", 11 ) == 0 )
   {
      if( !m->adapters || i < 0 || i >= m->nbAdapters )
         snprintf( resp, resp_size, "{\"error\":\"index out of range\"}" );
      else
      {
         pos = json_appendf( resp, resp_size, 0, "{\"id\":" );
         pos = ta_ref_json_string( resp, resp_size, pos, m->adapters[i].id );
         pos = json_appendf( resp, resp_size, pos, ",\"why\":" );
         pos = ta_ref_json_string( resp, resp_size, pos, m->adapters[i].why );
         json_appendf( resp, resp_size, pos, "}" );
      }
      return 1;
   }
   return 0;
}

/* Generates the case's series from (gen_shape, gen_seed, gen_n) into the input
 * buffers, mapping real inputs the way the driver does: close, then volume.
 * Returns 1, 0 when the request carries no seed, -1 on an unusable size. */
static int ta_ref_gen_inputs( const char *json, const TA_FuncHandle *handle,
                              const TA_FuncInfo *fi )
{
   double *const bufs[6] = { g_inBuf0, g_inBuf1, g_inBuf2, g_inBuf3, g_inBuf4, g_inBuf5 };
   unsigned int i;
   int k, realIdx = 0, n;

   if( !json_find_int( json, "gen_present" ) ) return 0;
   n = json_find_int( json, "gen_n" );
   if( n < 1 || n > TA_REF_MAXN || n > MAX_ARRAY_SIZE ) return -1;

   fuzz_gen( json_find_int( json, "gen_shape" ), json_find_int( json, "gen_seed" ), n,
             g_refGen[0], g_refGen[1], g_refGen[2], g_refGen[3], g_refGen[4], g_refGen[5] );
   g_refGenN = n;
   for( k = 0; k < 6; k++ )
      memcpy( bufs[k], g_refGen[k], (size_t)n * sizeof(double) );

   for( i = 0; i < fi->nbInput; i++ )
   {
      const TA_InputParameterInfo *ii;
      TA_GetInputParameterInfo( handle, i, &ii );
      if( ii->type != TA_Input_Real ) continue;
      memcpy( bufs[realIdx < 4 ? realIdx : 3], g_refGen[realIdx == 1 ? 4 : 3],
              (size_t)n * sizeof(double) );
      realIdx++;
   }
   return 1;
}

static int g_refMetastock;

/* Applies the request's unstablePeriod to the ids the function's own handler
 * sets, which the builder checked name the same functions in the release, and
 * its "metastock" to the release's compatibility mode. Returns -1 for a
 * non-zero period on a function that has none. */
static int ta_ref_set_unstable( const char *json, const char *func, int *set )
{
   int k = json_find_int( json, "unstablePeriod" ), i, j;
   *set = 0;
   g_refMetastock = json_find_int( json, "metastock" ) != 0;
   if( g_refMetastock )
      TA_SetCompatibility( TA_COMPATIBILITY_METASTOCK );
   if( k == 0 ) return 0;
   for( i = 0; ta_ref_unst[i].func; i++ )
      if( strcmp( ta_ref_unst[i].func, func ) == 0 )
      {
         for( j = 0; j < ta_ref_unst[i].nb; j++ )
            TA_SetUnstablePeriod( (TA_FuncUnstId)ta_ref_unst[i].ids[j], (unsigned int)k );
         *set = 1;
         return 0;
      }
   if( g_refMetastock )
      TA_SetCompatibility( TA_COMPATIBILITY_DEFAULT );
   g_refMetastock = 0;
   return -1;
}

static void ta_ref_reset_unstable( const char *func, int set )
{
   int i, j;
   if( g_refMetastock )
      TA_SetCompatibility( TA_COMPATIBILITY_DEFAULT );
   g_refMetastock = 0;
   if( !set ) return;
   for( i = 0; ta_ref_unst[i].func; i++ )
      if( strcmp( ta_ref_unst[i].func, func ) == 0 )
         for( j = 0; j < ta_ref_unst[i].nb; j++ )
            TA_SetUnstablePeriod( (TA_FuncUnstId)ta_ref_unst[i].ids[j], 0 );
}

/* The seeded case as the member's hooks see it. */
static void ta_ref_case( const char *json, const TA_FuncHandle *handle, const TA_FuncInfo *fi,
                         TA_ParamHolder *params, int startIdx, int endIdx, TaRefCase *c )
{
   static const char *names[TA_REF_MAXOPT];
   static double values[TA_REF_MAXOPT];
   TA_Integer lookback = 0;
   unsigned int i;

   for( i = 0; i < fi->nbOptInput && i < TA_REF_MAXOPT; i++ )
   {
      const TA_OptInputParameterInfo *oi;
      TA_GetOptInputParameterInfo( handle, i, &oi );
      names[i]  = oi->paramName;
      values[i] = (oi->type == TA_OptInput_RealRange || oi->type == TA_OptInput_RealList)
                  ? json_find_double( json, oi->paramName )
                  : (oi->type == TA_OptInput_IntegerList && !json_has_field( json, oi->paramName ))
                  ? oi->defaultValue
                  : (double)json_find_int( json, oi->paramName );
   }
   c->func     = fi->name;
   c->open     = g_refGen[0]; c->high = g_refGen[1]; c->low = g_refGen[2];
   c->close    = g_refGen[3]; c->volume = g_refGen[4];
   c->n        = g_refGenN;
   c->startIdx = startIdx;
   c->endIdx   = endIdx;
   c->lookback = (TA_GetLookback( params, &lookback ) == TA_SUCCESS) ? (int)lookback : -1;
   c->metastock = g_refMetastock;
   c->nbOpt    = (int)i;
   c->optName  = names;
   c->optValue = values;
}

/* The member's verdict on a seeded case, or -1 to compare it. */
static int ta_ref_waived( const TaRefCase *c )
{
   int w;

   if( !ta_ref_member.waive ) return -1;
   w = ta_ref_member.waive( c );
   return (w >= 0 && w < ta_ref_member.nbWaivers) ? w : -1;
}

/* Appends "adapted<i>":k only for an adapter that rewrote k > 0 elements. */
static int ta_ref_adapt( char *resp, int resp_size, int pos, const TaRefCase *c,
                         int outBegIdx, int outNBElement )
{
   int i, k;

   for( i = 0; ta_ref_member.adapters && i < ta_ref_member.nbAdapters; i++ )
   {
      k = ta_ref_member.adapters[i].adapt( c, outBegIdx, outNBElement, g_outBufV );
      if( k > 0 )
         pos = json_appendf( resp, resp_size, pos, ",\"adapted%d\":%d", i, k );
   }
   return pos;
}

/* Appends the 64-bit digest of the raw outputs, in logical output order, and
 * closes the response. */
static void ta_ref_append_hash( char *resp, int resp_size, int pos, const TA_FuncInfo *fi,
                                const int *outputIsInteger, TA_RetCode rc, int outNBElement )
{
   unsigned long long h = fuzz_hash_init();
   unsigned int o;
   int r = 0, n = 0;

   if( rc == TA_SUCCESS && outNBElement > 0 )
      for( o = 0; o < fi->nbOutput && o < TA_SERVE_MAX_OUTPUT; o++ )
      {
         if( outputIsInteger[o] )
            h = fuzz_hash_bytes( h, g_outIntBufV[n++], (unsigned long)outNBElement * sizeof(int) );
         else
            h = fuzz_hash_bytes( h, g_outBufV[r++], (unsigned long)outNBElement * sizeof(double) );
      }
   h = fuzz_hash_fin( h );
   json_appendf( resp, resp_size, pos, ",\"out_hash\":\"%016llx\"}", h );
}
