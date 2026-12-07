// Development fixture driver. Its settings mirror the pinned web encoder API.
#include "encoder/basisu_comp.h"
#include "encoder/basisu_enc.h"

#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

int main(int argc, char **argv)
{
    if (argc != 8)
    {
        std::cerr << "Usage: encode-raw input.rgba width height etc1s|uastc|uastc-zstd alpha srgb output.ktx2\n";
        return 2;
    }
    const unsigned width = std::stoul(argv[2]);
    const unsigned height = std::stoul(argv[3]);
    const std::string mode(argv[4]);
    const bool alpha = std::string(argv[5]) == "1";
    const bool srgb = std::string(argv[6]) == "1";
    if (!width || !height || width > 16384 || height > 16384 ||
        (mode != "etc1s" && mode != "uastc" && mode != "uastc-zstd"))
        return 2;

    std::ifstream source(argv[1], std::ios::binary | std::ios::ate);
    const size_t size = size_t(width) * height * 4;
    if (!source || source.tellg() != std::streamoff(size))
        return 3;
    source.seekg(0);
    std::vector<uint8_t> pixels(size);
    if (!source.read(reinterpret_cast<char *>(pixels.data()), std::streamsize(size)))
        return 3;
    if (!basisu::basisu_encoder_init())
        return 4;

    basisu::job_pool jobs(1);
    basisu::basis_compressor_params params;
    params.set_format_mode(mode == "etc1s" ? basist::basis_tex_format::cETC1S : basist::basis_tex_format::cUASTC_LDR_4x4);
    params.m_create_ktx2_file = true;
    params.m_ktx2_uastc_supercompression = mode == "uastc-zstd" ? basist::KTX2_SS_ZSTANDARD : basist::KTX2_SS_NONE;
    params.m_ktx2_and_basis_srgb_transfer_function = srgb;
    params.m_perceptual = srgb;
    params.m_mip_srgb = srgb;
    params.m_mip_gen = true;
    params.m_check_for_alpha = true;
    params.m_force_alpha = alpha;
    params.m_quality_level = 255;
    params.m_source_images.resize(1);
    params.m_source_images[0].resize(width, height);
    std::memcpy(params.m_source_images[0].get_ptr(), pixels.data(), size);
    pixels.clear();
    pixels.shrink_to_fit();
    params.m_pJob_pool = &jobs;
    params.m_multithreading = false;
    params.m_read_source_images = false;
    params.m_write_output_basis_or_ktx2_files = false;

    basisu::basis_compressor compressor;
    if (!compressor.init(params))
        return 5;
    const auto status = compressor.process();
    if (status != basisu::basis_compressor::cECSuccess)
    {
        std::cerr << "Encoder failed: " << unsigned(status) << '\n';
        return 6;
    }
    const auto &output = compressor.get_output_ktx2_file();
    std::ofstream destination(argv[7], std::ios::binary);
    if (!destination.write(reinterpret_cast<const char *>(output.data()), std::streamsize(output.size())))
        return 7;
    std::cout << output.size() << " bytes\n";
    return 0;
}
