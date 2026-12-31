// Opti Gods in-game wordmark with independently colored tagline text.
// The logo texture is a luminance map so its bevels stay visible in any color.
#include "ReShade.fxh"

texture texOptiGodsLogo < source = "OptiGodsLogo3D.png"; >
{
    Width = 1024;
    Height = 256;
    Format = RGBA8;
};
sampler sOptiGodsLogo
{
    Texture = texOptiGodsLogo;
    AddressU = CLAMP;
    AddressV = CLAMP;
    MinFilter = LINEAR;
    MagFilter = LINEAR;
};

texture texOptiGodsTagline < source = "OptiGodsTagline.png"; >
{
    Width = 512;
    Height = 64;
    Format = RGBA8;
};
sampler sOptiGodsTagline
{
    Texture = texOptiGodsTagline;
    AddressU = CLAMP;
    AddressV = CLAMP;
    MinFilter = LINEAR;
    MagFilter = LINEAR;
};

uniform float3 fLogoColor <
    ui_type = "color";
    ui_label = "Logo color";
> = float3(0.92, 0.88, 0.76);

uniform float3 fTextColor <
    ui_type = "color";
    ui_label = "Text color";
> = float3(1.0, 1.0, 1.0);

uniform bool bSpin <
    ui_label = "Spin logo";
> = false;

uniform float fTimer < source = "timer"; >;

float4 SampleLogo(float2 uv)
{
    if (any(uv < 0.0) || any(uv > 1.0))
        return float4(0.0, 0.0, 0.0, 0.0);
    return tex2D(sOptiGodsLogo, uv);
}

float4 CompositeOptiGods(float2 uv)
{
    float4 back = tex2D(ReShade::BackBuffer, uv);
    const float logoAspect = 4.0;
    const float logoHeight = 0.080 * BUFFER_HEIGHT;
    const float2 logoSize = float2(logoHeight * logoAspect, logoHeight);
    float2 pixelOffset = (uv - float2(0.5, 0.11)) * float2(BUFFER_WIDTH, BUFFER_HEIGHT);

    if (bSpin)
    {
        float angle = fTimer * 0.001 * 0.18 * 6.2831853;
        float sine = sin(angle);
        float cosine = cos(angle);
        pixelOffset = float2(
            cosine * pixelOffset.x - sine * pixelOffset.y,
            sine * pixelOffset.x + cosine * pixelOffset.y
        );
    }

    float2 logoUV = pixelOffset / logoSize + 0.5;
    float2 extrusion = float2(2.4 / logoSize.x, 2.4 / logoSize.y);
    if (any(logoUV < -extrusion * 3.0) || any(logoUV > 1.0 + extrusion * 3.0))
        return back;

    float4 face = SampleLogo(logoUV);
    float extrudedAlpha = max(
        SampleLogo(logoUV - extrusion).a,
        max(
            SampleLogo(logoUV - extrusion * 2.0).a,
            SampleLogo(logoUV - extrusion * 3.0).a
        )
    );
    float shadow = saturate(extrudedAlpha - face.a * 0.72);
    float3 result = lerp(back.rgb, float3(0.018, 0.012, 0.020), shadow * 0.88);

    float highlightEdge = saturate(face.a - SampleLogo(logoUV + extrusion).a);
    float3 faceColor = saturate(face.rgb * fLogoColor + highlightEdge * 0.12);
    result = lerp(result, faceColor, saturate(face.a));
    float4 outputColor = float4(result, back.a);

    const float taglineWidth = 0.24;
    const float taglineHeight = taglineWidth / 8.0;
    float2 taglineUV = (uv - float2(0.5, 0.171)) / float2(taglineWidth, taglineHeight) + 0.5;
    if (any(taglineUV < 0.0) || any(taglineUV > 1.0))
        return outputColor;
    float4 tagline = tex2D(sOptiGodsTagline, taglineUV);
    return float4(
        lerp(outputColor.rgb, fTextColor, saturate(tagline.a)),
        outputColor.a
    );
}

float4 PS_OptiGodsOverlay(float4 vpos : SV_Position, float2 uv : TEXCOORD) : SV_Target
{
    return CompositeOptiGods(uv);
}

technique OptiGodsOverlay < ui_label = "Opti Gods 3D Overlay"; >
{
    pass
    {
        VertexShader = PostProcessVS;
        PixelShader = PS_OptiGodsOverlay;
    }
}
