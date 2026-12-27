/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Four doubles at once, for the generated TA_<NAME>_Lanes kernels.
 *
 * Every operation gives each lane the bits the scalar code gives that bar, so
 * keep it that way: no reciprocal estimate, no fmin/fmax whose answer for a NaN
 * or a signed zero differs from the C conditional, no fused product the scalar
 * code does not fuse.
 *
 * PRIVATE to ta-lib.
 */

#ifndef TA_LANES_H
#define TA_LANES_H

#include <stdint.h>
#include <string.h>

/* Not Windows: gcc there spills 32-byte vectors to a 16-byte aligned stack. */
#if defined( __GNUC__ ) && defined( __x86_64__ ) && !defined( _WIN32 ) && !defined( __CYGWIN__ )
   #define TA_LANES 1
#elif defined( __GNUC__ ) && defined( __aarch64__ ) && defined( __ARM_NEON ) && !defined( _WIN32 )
   #define TA_LANES 1
#else
   #define TA_LANES 0
#endif

#if TA_LANES

/* Kept out of the function it serves, whose own code must stay as it is without. */
#define TA_LANES_NOINLINE __attribute__((noinline))

#if defined( __x86_64__ )

#include <immintrin.h>

#define TA_LANES_AVAILABLE __builtin_cpu_supports("fma")
#define TA_LANES_TARGET __attribute__((target("fma")))
#define TA_LANES_INLINE static __inline__ __attribute__((always_inline, target("fma")))

typedef __m256d TA_V4;

TA_LANES_INLINE TA_V4 ta_v4_all( double x ) { return _mm256_set1_pd( x ); }
TA_LANES_INLINE TA_V4 ta_v4_of( double a, double b, double c, double d ) { return _mm256_setr_pd( a, b, c, d ); }
TA_LANES_INLINE TA_V4 ta_v4_load( const double *p ) { return _mm256_loadu_pd( p ); }
TA_LANES_INLINE void ta_v4_store( double *p, TA_V4 a ) { _mm256_storeu_pd( p, a ); }
TA_LANES_INLINE TA_V4 ta_v4_add( TA_V4 a, TA_V4 b ) { return _mm256_add_pd( a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_sub( TA_V4 a, TA_V4 b ) { return _mm256_sub_pd( a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_mul( TA_V4 a, TA_V4 b ) { return _mm256_mul_pd( a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_div( TA_V4 a, TA_V4 b ) { return _mm256_div_pd( a, b ); }
/* a*b + c, rounded once */
TA_LANES_INLINE TA_V4 ta_v4_fma( TA_V4 a, TA_V4 b, TA_V4 c ) { return _mm256_fmadd_pd( a, b, c ); }
TA_LANES_INLINE TA_V4 ta_v4_neg( TA_V4 a ) { return _mm256_xor_pd( a, _mm256_set1_pd( -0.0 ) ); }
TA_LANES_INLINE TA_V4 ta_v4_abs( TA_V4 a ) { return _mm256_andnot_pd( _mm256_set1_pd( -0.0 ), a ); }
/* a > b ? a : b */
TA_LANES_INLINE TA_V4 ta_v4_max( TA_V4 a, TA_V4 b ) { return _mm256_max_pd( a, b ); }
/* a < b ? a : b */
TA_LANES_INLINE TA_V4 ta_v4_min( TA_V4 a, TA_V4 b ) { return _mm256_min_pd( a, b ); }
/* Masks: all ones where true. */
TA_LANES_INLINE TA_V4 ta_v4_lt( TA_V4 a, TA_V4 b ) { return _mm256_cmp_pd( a, b, _CMP_LT_OQ ); }
TA_LANES_INLINE TA_V4 ta_v4_le( TA_V4 a, TA_V4 b ) { return _mm256_cmp_pd( a, b, _CMP_LE_OQ ); }
TA_LANES_INLINE TA_V4 ta_v4_eq( TA_V4 a, TA_V4 b ) { return _mm256_cmp_pd( a, b, _CMP_EQ_OQ ); }
TA_LANES_INLINE TA_V4 ta_v4_and( TA_V4 m, TA_V4 a ) { return _mm256_and_pd( m, a ); }
TA_LANES_INLINE TA_V4 ta_v4_or( TA_V4 m, TA_V4 a ) { return _mm256_or_pd( m, a ); }
/* a where m is false, +0.0 where it is true */
TA_LANES_INLINE TA_V4 ta_v4_andnot( TA_V4 m, TA_V4 a ) { return _mm256_andnot_pd( m, a ); }
TA_LANES_INLINE TA_V4 ta_v4_not( TA_V4 m ) { return _mm256_xor_pd( m, _mm256_castsi256_pd( _mm256_set1_epi32( -1 ) ) ); }
/* m ? a : b */
TA_LANES_INLINE TA_V4 ta_v4_select( TA_V4 m, TA_V4 a, TA_V4 b ) { return _mm256_blendv_pd( b, a, m ); }

/* Rows to columns: v[k] holds four bars of lane k, and leaves as bar k of the
 * four lanes; and back. */
TA_LANES_INLINE void ta_v4_turn( TA_V4 v[4] )
{
   const TA_V4 a = _mm256_permute2f128_pd( v[0], v[2], 0x20 );
   const TA_V4 b = _mm256_permute2f128_pd( v[1], v[3], 0x20 );
   const TA_V4 c = _mm256_permute2f128_pd( v[0], v[2], 0x31 );
   const TA_V4 d = _mm256_permute2f128_pd( v[1], v[3], 0x31 );
   v[0] = _mm256_unpacklo_pd( a, b );
   v[1] = _mm256_unpackhi_pd( a, b );
   v[2] = _mm256_unpacklo_pd( c, d );
   v[3] = _mm256_unpackhi_pd( c, d );
}

#else

#include <arm_neon.h>

#define TA_LANES_AVAILABLE 1
#define TA_LANES_TARGET
#define TA_LANES_INLINE static __inline__ __attribute__((always_inline))

typedef struct { float64x2_t lo, hi; } TA_V4;

#define TA_V4_EACH1( f, a ) TA_V4 r; r.lo = f( a.lo ); r.hi = f( a.hi ); return r
#define TA_V4_EACH2( f, a, b ) TA_V4 r; r.lo = f( a.lo, b.lo ); r.hi = f( a.hi, b.hi ); return r
#define TA_V4_BITS2( f, a, b ) TA_V4 r; \
   r.lo = vreinterpretq_f64_u64( f( vreinterpretq_u64_f64( a.lo ), vreinterpretq_u64_f64( b.lo ) ) ); \
   r.hi = vreinterpretq_f64_u64( f( vreinterpretq_u64_f64( a.hi ), vreinterpretq_u64_f64( b.hi ) ) ); return r
#define TA_V4_TEST2( f, a, b ) TA_V4 r; \
   r.lo = vreinterpretq_f64_u64( f( a.lo, b.lo ) ); r.hi = vreinterpretq_f64_u64( f( a.hi, b.hi ) ); return r

TA_LANES_INLINE TA_V4 ta_v4_all( double x ) { TA_V4 r; r.lo = r.hi = vdupq_n_f64( x ); return r; }
TA_LANES_INLINE TA_V4 ta_v4_load( const double *p ) { TA_V4 r; r.lo = vld1q_f64( p ); r.hi = vld1q_f64( p+2 ); return r; }
TA_LANES_INLINE TA_V4 ta_v4_of( double a, double b, double c, double d ) { double x[4]; x[0] = a; x[1] = b; x[2] = c; x[3] = d; return ta_v4_load( x ); }
TA_LANES_INLINE void ta_v4_store( double *p, TA_V4 a ) { vst1q_f64( p, a.lo ); vst1q_f64( p+2, a.hi ); }
TA_LANES_INLINE TA_V4 ta_v4_add( TA_V4 a, TA_V4 b ) { TA_V4_EACH2( vaddq_f64, a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_sub( TA_V4 a, TA_V4 b ) { TA_V4_EACH2( vsubq_f64, a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_mul( TA_V4 a, TA_V4 b ) { TA_V4_EACH2( vmulq_f64, a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_div( TA_V4 a, TA_V4 b ) { TA_V4_EACH2( vdivq_f64, a, b ); }
/* a*b + c, rounded once */
TA_LANES_INLINE TA_V4 ta_v4_fma( TA_V4 a, TA_V4 b, TA_V4 c ) { TA_V4 r; r.lo = vfmaq_f64( c.lo, a.lo, b.lo ); r.hi = vfmaq_f64( c.hi, a.hi, b.hi ); return r; }
TA_LANES_INLINE TA_V4 ta_v4_neg( TA_V4 a ) { TA_V4_EACH1( vnegq_f64, a ); }
TA_LANES_INLINE TA_V4 ta_v4_abs( TA_V4 a ) { TA_V4_EACH1( vabsq_f64, a ); }
/* Masks: all ones where true. */
TA_LANES_INLINE TA_V4 ta_v4_lt( TA_V4 a, TA_V4 b ) { TA_V4_TEST2( vcltq_f64, a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_le( TA_V4 a, TA_V4 b ) { TA_V4_TEST2( vcleq_f64, a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_eq( TA_V4 a, TA_V4 b ) { TA_V4_TEST2( vceqq_f64, a, b ); }
TA_LANES_INLINE TA_V4 ta_v4_and( TA_V4 m, TA_V4 a ) { TA_V4_BITS2( vandq_u64, m, a ); }
TA_LANES_INLINE TA_V4 ta_v4_or( TA_V4 m, TA_V4 a ) { TA_V4_BITS2( vorrq_u64, m, a ); }
/* a where m is false, +0.0 where it is true */
TA_LANES_INLINE TA_V4 ta_v4_andnot( TA_V4 m, TA_V4 a ) { TA_V4_BITS2( vbicq_u64, a, m ); }
TA_LANES_INLINE TA_V4 ta_v4_not( TA_V4 m )
{
   TA_V4 r;
   r.lo = vreinterpretq_f64_u32( vmvnq_u32( vreinterpretq_u32_f64( m.lo ) ) );
   r.hi = vreinterpretq_f64_u32( vmvnq_u32( vreinterpretq_u32_f64( m.hi ) ) );
   return r;
}
/* m ? a : b */
TA_LANES_INLINE TA_V4 ta_v4_select( TA_V4 m, TA_V4 a, TA_V4 b )
{
   TA_V4 r;
   r.lo = vbslq_f64( vreinterpretq_u64_f64( m.lo ), a.lo, b.lo );
   r.hi = vbslq_f64( vreinterpretq_u64_f64( m.hi ), a.hi, b.hi );
   return r;
}
/* a > b ? a : b */
TA_LANES_INLINE TA_V4 ta_v4_max( TA_V4 a, TA_V4 b ) { return ta_v4_select( ta_v4_lt( b, a ), a, b ); }
/* a < b ? a : b */
TA_LANES_INLINE TA_V4 ta_v4_min( TA_V4 a, TA_V4 b ) { return ta_v4_select( ta_v4_lt( a, b ), a, b ); }

/* Rows to columns: v[k] holds four bars of lane k, and leaves as bar k of the
 * four lanes; and back. */
TA_LANES_INLINE void ta_v4_turn( TA_V4 v[4] )
{
   const TA_V4 a = v[0], b = v[1], c = v[2], d = v[3];
   v[0].lo = vzip1q_f64( a.lo, b.lo );
   v[0].hi = vzip1q_f64( c.lo, d.lo );
   v[1].lo = vzip2q_f64( a.lo, b.lo );
   v[1].hi = vzip2q_f64( c.lo, d.lo );
   v[2].lo = vzip1q_f64( a.hi, b.hi );
   v[2].hi = vzip1q_f64( c.hi, d.hi );
   v[3].lo = vzip2q_f64( a.hi, b.hi );
   v[3].hi = vzip2q_f64( c.hi, d.hi );
}

#undef TA_V4_EACH1
#undef TA_V4_EACH2
#undef TA_V4_BITS2
#undef TA_V4_TEST2

#endif

/* The lanes whose every carried value starts on the bits the lane before ended
 * on, counted from the first and stopping at the first that does not. A value
 * comparison is not enough: 0.0 == -0.0, and the outputs would differ. */
static __inline__ int ta_lanes_joined( double (*start)[4], double (*end)[4], int nbCarried )
{
   int lane, i;
   for( lane = 1; lane < 4; lane++ )
      for( i = 0; i < nbCarried; i++ )
         if( memcmp( &start[i][lane], &end[i][lane-1], sizeof(double) ) != 0 )
            return lane;
   return 4;
}

/* Whether this file was built with -ffp-contract=off, or by a compiler that does
 * not fuse a product into a sum unasked. One that does would fuse in the kernel,
 * whose target has the instruction, and not in the function it stands for. */
TA_LANES_NOINLINE TA_LANES_TARGET static int ta_lanes_unfused( void )
{
   volatile double x = 1.0 + 1.0/134217728.0, y = 1.0 + 1.0/67108864.0;
   const double a = x, b = y;
   return a*a - b == 0.0;
}

/* in[0..nb) and out[0..nb) share no element. */
static __inline__ int ta_lanes_apart( const double *in, const double *out, int nb )
{
   const uintptr_t a = (uintptr_t)in, b = (uintptr_t)out;
   return (a > b ? a - b : b - a) >= (uintptr_t)nb*sizeof(double);
}

/* The shortest range any function's stretches are for. */
#define TA_LANES_LEAST 256

/* Bars a stretch starts early. decay: after which no bit of a start is left.
 * delayed: the filter also carries the bar before last. The two values must
 * agree at once, and rounding keeps them a few last bits apart for a time that
 * grows with the square of the period. The 256 is measured: fewer bars cost
 * stretches done twice, never a value.
 */
static __inline__ int ta_lanes_warm( int decay, int delayed )
{
   const int64_t bars = decay + (delayed ? (int64_t)decay*decay/256 : 0);
   return ((int)(bars < (1<<27) ? bars : (1<<27)) + 7) & ~3;
}

/* Bars from which the stretches are faster than the loop. */
static __inline__ int ta_lanes_least( int warm, int halves )
{
   const int bars = halves*(warm/2);
   return bars > TA_LANES_LEAST ? bars : TA_LANES_LEAST;
}

#endif

#endif
